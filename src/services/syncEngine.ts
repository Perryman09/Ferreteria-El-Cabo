/**
 * Motor de sincronización offline-first.
 *
 * - Detecta conectividad real: `navigator.onLine` + fallos de red/timeout al llamar a Supabase.
 * - Procesa `sync_queue` en orden FIFO (createdAt ascendente), de uno en uno y con candado en memoria.
 * - Tablas con id UUID generado en el cliente (customers): INSERT normal; un 23505 en la PK significa
 *   que ya subió en un intento previo → éxito idempotente.
 * - Registros cuyo id lo asigna Postgres o un RPC (cash_sessions vía open_cash_session, sales vía
 *   process_pos_sale, cash_movements/sale_items identity): se usa `tempLocalId` y, al subir el padre,
 *   se reemplazan sus referencias en el resto de la cola por el id real devuelto.
 * - Nunca modifica el esquema de la BD ni depende de cambios en RLS.
 */
import { getCachedAuthUser, isNetworkError, isSupabaseConfigured, supabase } from '@/lib/supabase';
import { hasAuditSchema } from '@/lib/serverSchema';
import type { Json } from '@/types/database';
import type { SaleDocument } from '@/types/domain';
import {
  SYNC_QUEUE_CHANGED_EVENT,
  getSnapshot,
  listSyncQueue,
  removeSyncItem,
  replaceIdInQueue,
  setSnapshot,
  updateSyncItem,
  type SyncQueueItem,
} from './offlineStore';

// ------------------------------------------------------------------------------------------------
// Errores legibles (nunca `[object Object]`)
// ------------------------------------------------------------------------------------------------

interface PgLikeError {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

function asPgError(err: unknown): PgLikeError | null {
  if (!err || typeof err !== 'object') return null;
  const o = err as Record<string, unknown>;
  return {
    code: typeof o.code === 'string' ? o.code : undefined,
    message: typeof o.message === 'string' ? o.message : undefined,
    details: typeof o.details === 'string' ? o.details : undefined,
    hint: typeof o.hint === 'string' ? o.hint : undefined,
  };
}

function friendlyMessage(raw: string, code?: string): string {
  const msg = raw.trim();
  if (isNetworkError(new Error(msg))) {
    return 'Sin conexión con el servidor. La operación quedó guardada en el equipo y se sincronizará al volver la señal.';
  }
  if (code === '42501' || /permission denied|row-level security/i.test(msg)) {
    return `No tienes permiso para realizar esta operación (${msg}).`;
  }
  if (/JWT expired|invalid jwt|refresh token/i.test(msg)) {
    return 'La sesión expiró en el servidor. Vuelve a iniciar sesión para sincronizar.';
  }
  return msg;
}

/** Convierte cualquier error (Error, PostgrestError, AuthError, string, objeto) en texto legible. */
export function toErrorMessage(err: unknown, fallback = 'Ocurrió un error inesperado. Intenta de nuevo.'): string {
  if (err === null || err === undefined) return fallback;
  if (typeof err === 'string') return err.trim() ? friendlyMessage(err) : fallback;
  if (typeof err === 'number' || typeof err === 'boolean') return String(err);
  const pg = asPgError(err);
  const base =
    pg?.message ??
    (err instanceof Error ? err.message : undefined) ??
    (typeof (err as Record<string, unknown>).error_description === 'string'
      ? String((err as Record<string, unknown>).error_description)
      : undefined) ??
    (typeof (err as Record<string, unknown>).error === 'string' ? String((err as Record<string, unknown>).error) : undefined);
  if (base && base.trim() && base !== '[object Object]') {
    const extra = pg?.details && !base.includes(pg.details) ? ` (${pg.details})` : '';
    return friendlyMessage(`${base}${extra}`, pg?.code);
  }
  try {
    const json = JSON.stringify(err);
    if (json && json !== '{}' && json !== '[]') return json;
  } catch {
    // objeto circular: se usa el texto genérico
  }
  return fallback;
}

/** Fallo de red real: sin señal, `Failed to fetch`, timeout o abortado. */
export function isNetworkFailure(err: unknown): boolean {
  return isNetworkError(err);
}

function isUniqueViolation(err: unknown): boolean {
  const pg = asPgError(err);
  return pg?.code === '23505' || /duplicate key value/i.test(pg?.message ?? '');
}

/** 23505 sobre la clave primaria o la llave de idempotencia (client_uuid). */
function isPrimaryKeyConflict(err: unknown): boolean {
  const pg = asPgError(err);
  const text = `${pg?.message ?? ''} ${pg?.details ?? ''}`;
  return /_pkey|\(id\)=|client_uuid/i.test(text);
}

// ------------------------------------------------------------------------------------------------
// Estado observable
// ------------------------------------------------------------------------------------------------

export interface SyncEngineState {
  /** Conexión efectiva (navigator.onLine y sin fallos de red recientes contra Supabase). */
  online: boolean;
  syncing: boolean;
  pending: number;
  failed: number;
  items: SyncQueueItem[];
  lastSyncAt: string | null;
  lastError: string | null;
  /** Ítem que se está subiendo (para mostrar «Sincronizando X...»). */
  currentLabel: string | null;
}

let state: SyncEngineState = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  syncing: false,
  pending: 0,
  failed: 0,
  items: [],
  lastSyncAt: typeof localStorage !== 'undefined' ? localStorage.getItem('fec_last_sync_at') : null,
  lastError: null,
  currentLabel: null,
};

const listeners = new Set<(s: SyncEngineState) => void>();

function setState(patch: Partial<SyncEngineState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function getSyncState(): SyncEngineState {
  return state;
}

export function subscribeSync(listener: (s: SyncEngineState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

export async function refreshSyncState(): Promise<void> {
  const items = await listSyncQueue();
  setState({
    items,
    pending: items.filter((i) => i.status !== 'failed').length,
    failed: items.filter((i) => i.status === 'failed').length,
  });
}

/** Las llamadas a Supabase informan aquí si hubo fallo de red (modo local) o respuesta correcta. */
export function reportConnectivity(ok: boolean): void {
  const effective = ok && (typeof navigator === 'undefined' || navigator.onLine);
  if (state.online !== effective) setState({ online: effective });
}

// ------------------------------------------------------------------------------------------------
// Procesadores por entidad
// ------------------------------------------------------------------------------------------------

type Handler = (item: SyncQueueItem) => Promise<void>;

/** Mapa persistente id temporal → id real (para operaciones creadas después del remapeo). */
export const ID_MAP_SNAPSHOT = 'id_map';

async function remap(
  fromId: string | null | undefined,
  toId: string | null | undefined,
  registerId?: string,
): Promise<void> {
  if (!fromId || !toId || fromId === toId) return;
  await replaceIdInQueue(fromId, toId);
  const idMap = (await getSnapshot<Record<string, string>>(ID_MAP_SNAPSHOT)) ?? {};
  idMap[fromId] = toId;
  await setSnapshot(ID_MAP_SNAPSHOT, idMap);
  if (registerId) {
    const key = `active_cash_session:${registerId}`;
    const snap = await getSnapshot<{ session: { id: string } | null; drawer: unknown }>(key);
    if (snap?.session?.id === fromId) await setSnapshot(key, { ...snap, session: { ...snap.session, id: toId } });
  }
  // Referencias en las copias locales (sesión de caja activa y documentos de ventas offline)
  const docs = (await getSnapshot<Record<string, SaleDocument>>('offline_sale_docs')) ?? {};
  let dirty = false;
  for (const [key, doc] of Object.entries(docs)) {
    if (doc.sale.session_id === fromId) {
      doc.sale.session_id = toId;
      dirty = true;
    }
    if (key === fromId) {
      delete docs[key];
      dirty = true;
    }
  }
  if (dirty) await setSnapshot('offline_sale_docs', docs);
}

async function mapExistingOpenSession(item: SyncQueueItem): Promise<boolean> {
  const registerId = String(item.payload.registerId ?? '');
  if (!registerId) return false;
  const { data, error } = await supabase
    .from('cash_sessions')
    .select('id')
    .eq('register_id', registerId)
    .eq('status', 'open')
    .limit(1);
  if (error) throw error;
  const existing = data?.[0]?.id;
  if (!existing) return false;
  await remap(item.tempLocalId, existing, registerId);
  return true;
}

const handlers: Record<string, Handler> = {
  'cash_session:create': async (item) => {
    const { data, error } = await supabase.rpc('open_cash_session', {
      p_register_id: String(item.payload.registerId),
      p_breakdown: (item.payload.breakdown ?? []) as Json,
    });
    if (error) {
      // Turno ya abierto (intento previo interrumpido u otra terminal): se reutiliza el existente.
      if ((isUniqueViolation(error) || /ya tiene un turno abierto/i.test(error.message)) && (await mapExistingOpenSession(item))) {
        return;
      }
      throw error;
    }
    await remap(item.tempLocalId, data?.id, String(item.payload.registerId));
  },
  'cash_session:update': async (item) => {
    const { error } = await supabase.rpc('close_cash_session', {
      p_session_id: String(item.payload.sessionId),
      p_counted: (item.payload.counted ?? []) as Json,
      p_notes: String(item.payload.notes ?? ''),
    });
    if (error) {
      if (/no está abierta|not open|cerrad/i.test(error.message)) return; // ya se cerró en un intento previo
      throw error;
    }
  },
  'cash_movement:create': async (item) => {
    const { error } = await supabase.rpc('register_cash_movement', {
      p_session_id: String(item.payload.sessionId),
      p_type: item.payload.type as 'deposit' | 'withdrawal',
      p_breakdown: (item.payload.breakdown ?? []) as Json,
      p_reason: String(item.payload.reason ?? ''),
      ...(Number(item.payload.amount) > 0 ? { p_amount: Number(item.payload.amount) } : {}),
      ...(hasAuditSchema() && item.payload.clientUuid ? { p_client_uuid: String(item.payload.clientUuid) } : {}),
    });
    if (error) throw error;
  },
  'sale:create': async (item) => {
    // process_pos_sale es idempotente por client_uuid: si la venta ya existe devuelve el documento.
    const { data, error } = await supabase.rpc(item.payload.usd_rate ? 'process_pos_sale_usd' : 'process_pos_sale', {
      p_payload: { ...item.payload, ...(item.userId ? { sold_by: item.userId } : {}) } as unknown as Json,
    });
    if (error) {
      if (isUniqueViolation(error) && isPrimaryKeyConflict(error)) {
        const { data: found } = await supabase
          .from('sales')
          .select('id')
          .eq('client_uuid', String(item.payload.client_uuid))
          .limit(1);
        await remap(item.tempLocalId, found?.[0]?.id);
        return;
      }
      throw error;
    }
    const doc = data as unknown as SaleDocument | null;
    await remap(item.tempLocalId, doc?.sale?.id);
  },
  'sale_void:create': async (item) => {
    const { error } = await supabase.rpc('process_sale_return', { p_payload: item.payload as unknown as Json });
    if (error) {
      if (/ya fue (anulada|devuelta)|already/i.test(error.message)) return;
      throw error;
    }
  },
  'customer:create': async (item) => {
    const { error } = await supabase.from('customers').insert(item.payload as never);
    if (error) throw error;
  },
  'customer:update': async (item) => {
    const { id, ...patch } = item.payload as { id: string } & Record<string, unknown>;
    const { data, error } = await supabase.from('customers').update(patch as never).eq('id', id).select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('El cliente no existe en el servidor o no tienes permiso para modificarlo.');
  },
  'product:update': async (item) => {
    const { id, ...patch } = item.payload as { id: string } & Record<string, unknown>;
    const { data, error } = await supabase.from('products').update(patch as never).eq('id', id).select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error('No se actualizó el producto: no existe o tu usuario no tiene permiso «catalog.edit».');
    }
  },
  'product_bulk_status:update': async (item) => {
    const ids = (item.payload.ids as string[]) ?? [];
    const active = Boolean(item.payload.active);
    if (ids.length === 0) return;
    const { data, error } = await supabase.from('products').update({ active }).in('id', ids).select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error('No se actualizó ningún producto: tu usuario no tiene permiso «catalog.edit» o ya no existen.');
    }
  },
  'purchase:create': async (item) => {
    const { error } = await supabase.rpc('process_purchase', { p_payload: item.payload as unknown as Json });
    if (error) throw error;
  },
  'audit_event:create': async (item) => {
    const { error } = await supabase.rpc('log_client_event', {
      p_action: String(item.payload.action),
      p_entity: String(item.payload.entity),
      p_entity_id: String(item.payload.entityId),
      p_details: (item.payload.details ?? {}) as Json,
      p_register_id: item.payload.registerId ? String(item.payload.registerId) : undefined,
    });
    if (error) throw error;
  },
};

/**
 * 23505 sobre un campo único distinto a la PK (p. ej. SKU): busca el siguiente valor libre en Supabase
 * y devuelve el payload corregido. Las ventas no lo necesitan: su folio lo asigna Postgres (identity).
 */
async function resolveUniqueConflict(item: SyncQueueItem, err: unknown): Promise<Record<string, unknown> | null> {
  const pg = asPgError(err);
  const text = `${pg?.message ?? ''} ${pg?.details ?? ''}`;
  if (item.entity === 'product' && /sku/i.test(text) && typeof item.payload.sku === 'string' && item.payload.sku) {
    const base = String(item.payload.sku).replace(/-\d+$/, '');
    const { data, error } = await supabase.from('products').select('sku').ilike('sku', `${base}%`);
    if (error) throw error;
    const taken = new Set((data ?? []).map((r) => String(r.sku ?? '').toLowerCase()));
    for (let n = 2; n < 500; n++) {
      const candidate = `${base}-${n}`;
      if (!taken.has(candidate.toLowerCase())) return { ...item.payload, sku: candidate };
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------------------
// Ciclo de sincronización
// ------------------------------------------------------------------------------------------------

let running: Promise<SyncResult> | null = null;

/** Id del turno de caja al que pertenece una operación de la cola (null si no toca la caja). */
function sessionOf(item: SyncQueueItem): string | null {
  if (item.entity === 'cash_session') return item.action === 'create' ? item.tempLocalId : String(item.payload.sessionId ?? '') || null;
  if (item.entity === 'audit_event') return null;
  return String(item.payload.session_id ?? item.payload.sessionId ?? '') || null;
}

/** Operaciones de un turno que siguen en este equipo sin subir: mientras existan, el cierre no cuadraría. */
export async function pendingSessionOps(sessionId: string): Promise<SyncQueueItem[]> {
  return (await listSyncQueue()).filter((i) => sessionOf(i) === sessionId);
}

export interface SyncResult {
  synced: number;
  remaining: number;
  failed: number;
  lastError: string | null;
}

async function ensureFreshAuth(): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    // Sin sesión en este navegador: sin red no hay cómo renovarla; se reintenta luego.
    const { data: refreshed, error } = await supabase.auth.refreshSession();
    if (error || !refreshed.session) {
      if (error && isNetworkFailure(error)) throw error;
      setState({ lastError: 'Inicia sesión nuevamente para sincronizar las operaciones pendientes.' });
      return false;
    }
  }
  return true;
}

async function runQueue(opts: { refreshAuth: boolean }): Promise<SyncResult> {
  let synced = 0;
  let lastError: string | null = null;

  if (opts.refreshAuth) {
    try {
      const { error } = await supabase.auth.refreshSession();
      if (error && isNetworkFailure(error)) {
        reportConnectivity(false);
        await refreshSyncState();
        return { synced, remaining: state.pending + state.failed, failed: state.failed, lastError: toErrorMessage(error) };
      }
    } catch (err) {
      if (isNetworkFailure(err)) {
        reportConnectivity(false);
        await refreshSyncState();
        return { synced, remaining: state.pending + state.failed, failed: state.failed, lastError: toErrorMessage(err) };
      }
    }
  }

  const authOk = await ensureFreshAuth().catch((err) => {
    if (isNetworkFailure(err)) reportConnectivity(false);
    return false;
  });
  if (!authOk) {
    await refreshSyncState();
    return { synced, remaining: state.pending + state.failed, failed: state.failed, lastError: state.lastError };
  }

  const stored = await listSyncQueue();
  const queue = stored.filter((i) => i.status !== 'failed');
  const blockedTempIds = new Set<string>();
  // Ids temporales de ítems fallidos: los hijos que los referencian esperan a que se resuelvan.
  for (const f of stored.filter((i) => i.status === 'failed')) {
    if (f.tempLocalId) blockedTempIds.add(f.tempLocalId);
  }

  const { data: auth } = await supabase.auth.getSession();
  const currentUserId = auth.session?.user.id ?? null;
  const cachedUser = getCachedAuthUser();
  const isAdmin = cachedUser?.id === currentUserId && cachedUser?.role === 'admin';

  for (const original of queue) {
    // Releer el ítem: un remap previo pudo cambiar su payload.
    const currentQueue = await listSyncQueue();
    const fresh = currentQueue.find((i) => i.queueId === original.queueId);
    if (!fresh) continue;
    let item = fresh;
    if (item.userId && currentUserId && item.userId !== currentUserId && !isAdmin) {
      await updateSyncItem(item.queueId, {
        lastError: 'En espera: la hizo otro usuario. Se subirá cuando él o un administrador inicie sesión en este equipo.',
      });
      if (item.tempLocalId) blockedTempIds.add(item.tempLocalId);
      continue;
    }
    if (item.entity === 'cash_session' && item.action === 'update') {
      const sid = sessionOf(item);
      if (currentQueue.some((i) => i.queueId !== item.queueId && i.createdAt <= item.createdAt && sessionOf(i) === sid)) {
        lastError = 'El cierre de caja espera a que suban las operaciones anteriores de ese turno.';
        await updateSyncItem(item.queueId, { lastError });
        continue;
      }
    }
    const serialized = JSON.stringify(item.payload);
    if ([...blockedTempIds].some((t) => serialized.includes(t))) {
      await updateSyncItem(item.queueId, { lastError: 'En espera: depende de una operación anterior con error.' });
      continue;
    }

    const handler = handlers[`${item.entity}:${item.action}`];
    if (!handler) {
      await updateSyncItem(item.queueId, { status: 'failed', lastError: `Operación no soportada (${item.entity}/${item.action}).` });
      continue;
    }

    setState({ currentLabel: item.label });
    await updateSyncItem(item.queueId, { status: 'syncing' });

    let attempt = 0;
    // máximo 2 reintentos por conflicto de campo único (23505 que no es PK)
    for (;;) {
      try {
        await handler(item);
        await removeSyncItem(item.queueId);
        synced++;
        reportConnectivity(true);
        break;
      } catch (err) {
        if (isNetworkFailure(err)) {
          // Corte de red durante la subida: se pausa el ciclo y el ítem queda pendiente.
          await updateSyncItem(item.queueId, { status: 'pending', lastError: toErrorMessage(err) });
          reportConnectivity(false);
          setState({ currentLabel: null });
          await refreshSyncState();
          return { synced, remaining: state.pending + state.failed, failed: state.failed, lastError: toErrorMessage(err) };
        }
        if (isUniqueViolation(err) && isPrimaryKeyConflict(err)) {
          // Ya subió en un intento previo interrumpido: éxito idempotente.
          await removeSyncItem(item.queueId);
          synced++;
          break;
        }
        if (isUniqueViolation(err) && attempt < 2) {
          const nextPayload = await resolveUniqueConflict(item, err).catch(() => null);
          if (nextPayload) {
            attempt++;
            item = { ...item, payload: nextPayload, retries: item.retries + 1 };
            await updateSyncItem(item.queueId, { payload: nextPayload, retries: item.retries });
            continue;
          }
        }
        lastError = toErrorMessage(err);
        await updateSyncItem(item.queueId, { status: 'failed', retries: item.retries + 1, lastError });
        if (item.tempLocalId) blockedTempIds.add(item.tempLocalId);
        break;
      }
    }
  }

  setState({ currentLabel: null });
  await refreshSyncState();
  return { synced, remaining: state.pending + state.failed, failed: state.failed, lastError };
}

/** Candado entre pestañas: dos ventanas abiertas no suben la misma cola a la vez. */
function withQueueLock<T>(run: () => Promise<T>, busy: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return run();
  return navigator.locks.request('fec-sync-queue', { ifAvailable: true }, (lock) => (lock ? run() : busy())) as Promise<T>;
}

/** Sincroniza la cola ahora (con candado: nunca dos corridas en paralelo). */
export async function syncNow(opts: { refreshAuth?: boolean } = {}): Promise<SyncResult> {
  if (running) return running;
  if (!isSupabaseConfigured || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    await refreshSyncState();
    return { synced: 0, remaining: state.pending + state.failed, failed: state.failed, lastError: null };
  }
  setState({ syncing: true });
  running = (async () => {
    try {
      const res = await withQueueLock(
        () => runQueue({ refreshAuth: Boolean(opts.refreshAuth) }),
        async () => {
          await refreshSyncState();
          return { synced: 0, remaining: state.pending + state.failed, failed: state.failed, lastError: null };
        },
      );
      if (res.synced > 0 || res.remaining === 0) {
        const now = new Date().toISOString();
        localStorage.setItem('fec_last_sync_at', now);
        setState({ lastSyncAt: now });
      }
      setState({ lastError: res.lastError });
      if (res.synced > 0 && res.remaining === 0) {
        for (const cb of drainedCallbacks) await Promise.resolve(cb(res)).catch(() => undefined);
      }
      return res;
    } catch (err) {
      const msg = toErrorMessage(err);
      setState({ lastError: msg });
      return { synced: 0, remaining: state.pending + state.failed, failed: state.failed, lastError: msg };
    } finally {
      running = null;
      setState({ syncing: false, currentLabel: null });
    }
  })();
  return running;
}

/** Devuelve los ítems con error a pendientes y vuelve a intentar. */
export async function retryFailedSync(): Promise<SyncResult> {
  const items = await listSyncQueue();
  for (const it of items.filter((i) => i.status === 'failed')) {
    await updateSyncItem(it.queueId, { status: 'pending', lastError: null });
  }
  return syncNow({ refreshAuth: true });
}

/** Descarta un ítem con error (el dato local se conserva en las copias del equipo). */
export async function discardSyncItem(queueId: string): Promise<void> {
  await removeSyncItem(queueId);
  await refreshSyncState();
}

const drainedCallbacks = new Set<(res: SyncResult) => void | Promise<void>>();

async function probeConnection(): Promise<void> {
  try {
    const { error } = await supabase.from('currency_denominations').select('value').limit(1);
    reportConnectivity(!error || !isNetworkFailure(error));
  } catch (err) {
    reportConnectivity(!isNetworkFailure(err));
  }
}

let engineStarted = false;

/**
 * Arranca los disparadores: evento `online`, regreso de foco (`visibilitychange`), intervalo de 30 s
 * (solo si hay pendientes) y el botón «Sincronizar ahora». Al vaciar la cola se ejecuta `onDrained`.
 */
export function startSyncEngine(onDrained?: (res: SyncResult) => void | Promise<void>): () => void {
  if (onDrained) drainedCallbacks.add(onDrained);
  const cleanups: Array<() => void> = [() => onDrained && drainedCallbacks.delete(onDrained)];
  if (engineStarted || typeof window === 'undefined') {
    return () => cleanups.forEach((c) => c());
  }
  engineStarted = true;

  const onQueueChanged = () => void refreshSyncState();
  const onOnline = () => {
    reportConnectivity(true);
    void syncNow({ refreshAuth: true });
  };
  const onOffline = () => reportConnectivity(false);
  const onVisible = () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      void (async () => {
        if (!state.online) await probeConnection();
        await syncNow({ refreshAuth: true });
      })();
    }
  };
  window.addEventListener(SYNC_QUEUE_CHANGED_EVENT, onQueueChanged);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);

  const timer = window.setInterval(() => {
    if (!navigator.onLine) return;
    if (state.pending > 0) {
      void syncNow();
    } else if (!state.online) {
      void probeConnection();
    }
  }, 30_000);

  void refreshSyncState().then(() => {
    if (navigator.onLine && state.pending > 0) void syncNow({ refreshAuth: true });
  });

  const stop = () => {
    engineStarted = false;
    window.removeEventListener(SYNC_QUEUE_CHANGED_EVENT, onQueueChanged);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
    window.clearInterval(timer);
  };
  cleanups.push(stop);
  return () => cleanups.forEach((c) => c());
}
