/**
 * Almacenamiento local offline-first (IndexedDB nativa, sin dependencias).
 *
 * Base de datos `ferreteria_el_cabo_offline` con dos almacenes:
 *  - `cache_snapshots`: última copia válida traída de Supabase (productos, categorías, marcas, unidades,
 *    clientes, proveedores, sesión de caja activa, ventas y movimientos de caja), más los cambios locales
 *    pendientes ya aplicados, para que la app siga operando sin internet.
 *  - `sync_queue`: cola FIFO persistente de operaciones pendientes de subir a Supabase.
 */

import { getCachedAuthUser } from '@/lib/supabase';

const DB_NAME = 'ferreteria_el_cabo_offline';
const DB_VERSION = 1;
const SNAPSHOTS = 'cache_snapshots';
const QUEUE = 'sync_queue';

/** Evento global que se emite cada vez que cambia la cola de sincronización. */
export const SYNC_QUEUE_CHANGED_EVENT = 'fec:sync-queue-changed';

export type SyncEntity =
  | 'sale'
  | 'cash_session'
  | 'cash_movement'
  | 'customer'
  | 'product'
  | 'product_bulk_status'
  | 'purchase'
  | 'sale_void'
  | 'audit_event';

export type SyncAction = 'create' | 'update' | 'delete';
export type SyncStatus = 'pending' | 'syncing' | 'failed';

export interface SyncQueueItem {
  queueId: string;
  /** Id temporal local para registros cuyo id definitivo lo asigna Postgres (serial/identity o RPC). */
  tempLocalId: string | null;
  entity: SyncEntity;
  action: SyncAction;
  payload: Record<string, unknown>;
  createdAt: string;
  status: SyncStatus;
  retries: number;
  /** Mensaje legible del último error (nunca un objeto crudo). */
  lastError: string | null;
  /** Descripción corta para el panel de sincronización. */
  label: string;
  /** Usuario que hizo la operación: solo él (o un administrador) la sube, para no registrarla a nombre de otro. */
  userId?: string | null;
}

export interface SnapshotRecord<T = unknown> {
  key: string;
  data: T;
  updatedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) {
        db.createObjectStore(SNAPSHOTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(QUEUE)) {
        const store = db.createObjectStore(QUEUE, { keyPath: 'queueId' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function notifyQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SYNC_QUEUE_CHANGED_EVENT));
  }
}

// ------------------------------------------------------------------------------------------------
// cache_snapshots
// ------------------------------------------------------------------------------------------------

export async function getSnapshot<T>(key: string): Promise<T | undefined> {
  if (!hasIdb()) return undefined;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(SNAPSHOTS, 'readonly').objectStore(SNAPSHOTS).get(key);
    req.onsuccess = () => resolve((req.result as SnapshotRecord<T> | undefined)?.data);
    req.onerror = () => reject(req.error);
  });
}

export async function setSnapshot<T>(key: string, data: T): Promise<void> {
  await setSnapshots({ [key]: data });
}

/** Guarda varias copias en una sola transacción. */
export async function setSnapshots(entries: Record<string, unknown>): Promise<void> {
  if (!hasIdb()) return;
  const db = await openDb();
  const tx = db.transaction(SNAPSHOTS, 'readwrite');
  const store = tx.objectStore(SNAPSHOTS);
  const updatedAt = new Date().toISOString();
  for (const [key, data] of Object.entries(entries)) {
    store.put({ key, data, updatedAt } satisfies SnapshotRecord);
  }
  await txDone(tx);
}

// ------------------------------------------------------------------------------------------------
// sync_queue
// ------------------------------------------------------------------------------------------------

export interface EnqueueInput {
  entity: SyncEntity;
  action: SyncAction;
  payload: Record<string, unknown>;
  label: string;
  tempLocalId?: string | null;
}

export async function enqueueSync(input: EnqueueInput): Promise<SyncQueueItem> {
  const item: SyncQueueItem = {
    queueId: crypto.randomUUID(),
    tempLocalId: input.tempLocalId ?? null,
    entity: input.entity,
    action: input.action,
    payload: JSON.parse(JSON.stringify(input.payload)) as Record<string, unknown>,
    createdAt: new Date().toISOString(),
    status: 'pending',
    retries: 0,
    lastError: null,
    label: input.label,
    userId: getCachedAuthUser()?.id ?? null,
  };
  if (!hasIdb()) throw new Error('El navegador no permite almacenamiento local (IndexedDB) para trabajar sin conexión.');
  const db = await openDb();
  const tx = db.transaction(QUEUE, 'readwrite');
  tx.objectStore(QUEUE).put(item);
  await txDone(tx);
  notifyQueueChanged();
  return item;
}

/** Cola completa en orden FIFO (createdAt ascendente). */
export async function listSyncQueue(): Promise<SyncQueueItem[]> {
  if (!hasIdb()) return [];
  const db = await openDb();
  const items = await new Promise<SyncQueueItem[]>((resolve, reject) => {
    const req = db.transaction(QUEUE, 'readonly').objectStore(QUEUE).index('createdAt').getAll();
    req.onsuccess = () => resolve((req.result as SyncQueueItem[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updateSyncItem(queueId: string, patch: Partial<Omit<SyncQueueItem, 'queueId'>>): Promise<void> {
  if (!hasIdb()) return;
  const db = await openDb();
  const tx = db.transaction(QUEUE, 'readwrite');
  const store = tx.objectStore(QUEUE);
  const req = store.get(queueId);
  req.onsuccess = () => {
    const current = req.result as SyncQueueItem | undefined;
    if (current) store.put({ ...current, ...patch, queueId });
  };
  await txDone(tx);
  notifyQueueChanged();
}

export async function removeSyncItem(queueId: string): Promise<void> {
  if (!hasIdb()) return;
  const db = await openDb();
  const tx = db.transaction(QUEUE, 'readwrite');
  tx.objectStore(QUEUE).delete(queueId);
  await txDone(tx);
  notifyQueueChanged();
}

function deepReplace(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value === from ? to : value;
  if (Array.isArray(value)) return value.map((v) => deepReplace(v, from, to));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = deepReplace(v, from, to);
    return out;
  }
  return value;
}

/**
 * Reemplaza en el resto de la cola todas las referencias a un id temporal por el id real
 * devuelto por Postgres (p. ej. turno de caja abierto offline o venta offline ya subida).
 */
export async function replaceIdInQueue(fromId: string, toId: string): Promise<number> {
  if (!hasIdb() || !fromId || fromId === toId) return 0;
  const items = await listSyncQueue();
  const db = await openDb();
  const tx = db.transaction(QUEUE, 'readwrite');
  const store = tx.objectStore(QUEUE);
  let changed = 0;
  for (const item of items) {
    const before = JSON.stringify(item.payload);
    if (!before.includes(fromId)) continue;
    const payload = deepReplace(item.payload, fromId, toId) as Record<string, unknown>;
    store.put({ ...item, payload });
    changed++;
  }
  await txDone(tx);
  if (changed > 0) notifyQueueChanged();
  return changed;
}
