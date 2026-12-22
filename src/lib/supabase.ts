import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
export const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ||
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ||
  '';

export const isSupabaseConfigured =
  supabaseUrl.length > 0 &&
  supabaseAnonKey.length > 0 &&
  !supabaseUrl.includes('TU-PROYECTO.supabase.co');

/** Tiempo máximo de espera por solicitud: una red «colgada» se trata como sin conexión (Modo local). */
const REQUEST_TIMEOUT_MS = 25_000;

/** Importaciones masivas pueden tardar más: no se les aplica el tiempo máximo. */
const NO_TIMEOUT_PATTERN = /\/rpc\/import_/;

const fetchWithTimeout: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (NO_TIMEOUT_PATTERN.test(url) || typeof AbortController === 'undefined') return fetch(input, init);
  const controller = new AbortController();
  const upstream = init?.signal;
  if (upstream) {
    if (upstream.aborted) controller.abort(upstream.reason);
    else upstream.addEventListener('abort', () => controller.abort(upstream.reason), { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('timeout: el servidor no respondió a tiempo')), REQUEST_TIMEOUT_MS);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
};

export const supabase: SupabaseClient<Database> = createClient<Database>(
  isSupabaseConfigured ? supabaseUrl : 'https://placeholder.supabase.co',
  isSupabaseConfigured ? supabaseAnonKey : 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    global: { fetch: fetchWithTimeout },
  },
);

/** Clave de localStorage con el usuario autenticado para operar sin conexión (Modo local). */
export const CACHED_AUTH_USER_KEY = 'fec_cached_auth_user';

export interface CachedAuthUser {
  id: string;
  email: string | null;
  full_name: string;
  role: string;
  cachedAt: string;
}

export function getCachedAuthUser(): CachedAuthUser | null {
  try {
    const raw = localStorage.getItem(CACHED_AUTH_USER_KEY);
    return raw ? (JSON.parse(raw) as CachedAuthUser) : null;
  } catch {
    return null;
  }
}

export function setCachedAuthUser(user: CachedAuthUser): void {
  try {
    localStorage.setItem(CACHED_AUTH_USER_KEY, JSON.stringify(user));
  } catch {
    // almacenamiento lleno o bloqueado: no impide operar
  }
}

export function clearCachedAuthUser(): void {
  try {
    localStorage.removeItem(CACHED_AUTH_USER_KEY);
  } catch {
    // ignorado
  }
}

export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  const name = typeof err === 'object' && err && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (/AuthRetryableFetchError|AbortError|TimeoutError/i.test(name)) return true;
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout|timed out|aborted|offline|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ECONNREFUSED|ENOTFOUND/i.test(msg);
}
