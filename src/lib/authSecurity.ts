/** Validaciones y protecciones del inicio de sesión (lado cliente; la seguridad real la aplica Supabase Auth + RLS). */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmail(raw: string): string | null {
  const email = raw.trim();
  if (!email) return 'Ingrese su correo electrónico.';
  if (email.length > 254 || !EMAIL_RE.test(email)) return 'El correo electrónico no es válido.';
  return null;
}

export interface PasswordCheck {
  ok: boolean;
  /** 0 a 4 */
  score: number;
  label: 'Muy débil' | 'Débil' | 'Aceptable' | 'Buena' | 'Fuerte';
  rules: Array<{ ok: boolean; text: string }>;
}

const COMMON_PASSWORDS = new Set([
  '12345678',
  '123456789',
  'password',
  'password1',
  'qwerty123',
  'contrasena',
  'contraseña',
  'abc12345',
  '11111111',
  'admin123',
  'ferreteria',
]);

export function checkPassword(password: string, email = ''): PasswordCheck {
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  const rules = [
    { ok: password.length >= 8, text: 'Mínimo 8 caracteres' },
    { ok: /[a-z]/.test(password) && /[A-Z]/.test(password), text: 'Mayúsculas y minúsculas' },
    { ok: /\d/.test(password), text: 'Al menos un número' },
    { ok: /[^A-Za-z0-9]/.test(password), text: 'Al menos un símbolo (ej. ! # $ %)' },
  ];
  const notCommon = !COMMON_PASSWORDS.has(password.toLowerCase()) && !(local.length >= 4 && password.toLowerCase().includes(local));
  let score = rules.filter((r) => r.ok).length;
  if (password.length >= 12) score += 1;
  if (!notCommon) score = Math.min(score, 1);
  score = Math.max(0, Math.min(4, score));
  const labels: PasswordCheck['label'][] = ['Muy débil', 'Débil', 'Aceptable', 'Buena', 'Fuerte'];
  // Obligatorio: longitud, mayúscula+minúscula, número y que no sea común
  const ok = rules[0].ok && rules[1].ok && rules[2].ok && notCommon;
  return {
    ok,
    score,
    label: labels[score],
    rules: [...rules, { ok: notCommon, text: 'No es una contraseña común ni contiene su correo' }],
  };
}

/* ---------- Bloqueo progresivo tras intentos fallidos ---------- */

const ATTEMPTS_KEY = 'pos.login-attempts';
const MAX_FREE_ATTEMPTS = 4;

interface AttemptState {
  count: number;
  lockedUntil: number;
}

function readAttempts(): AttemptState {
  try {
    const raw = localStorage.getItem(ATTEMPTS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AttemptState>;
      return { count: Number(p.count) || 0, lockedUntil: Number(p.lockedUntil) || 0 };
    }
  } catch {
    /* ignorar */
  }
  return { count: 0, lockedUntil: 0 };
}

/** Segundos restantes de bloqueo (0 si puede intentar). */
export function lockoutSecondsLeft(): number {
  const { lockedUntil } = readAttempts();
  return Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
}

/** Registra un intento fallido; del 5.º en adelante bloquea 30 s, 1 min, 2 min, 5 min, 15 min... */
export function registerFailedAttempt(): { attemptsLeft: number; lockSeconds: number } {
  const st = readAttempts();
  const count = st.count + 1;
  let lockSeconds = 0;
  if (count > MAX_FREE_ATTEMPTS) {
    const steps = [30, 60, 120, 300, 900];
    lockSeconds = steps[Math.min(count - MAX_FREE_ATTEMPTS - 1, steps.length - 1)];
  }
  localStorage.setItem(ATTEMPTS_KEY, JSON.stringify({ count, lockedUntil: lockSeconds ? Date.now() + lockSeconds * 1000 : 0 }));
  return { attemptsLeft: Math.max(0, MAX_FREE_ATTEMPTS - count), lockSeconds };
}

export function clearFailedAttempts(): void {
  localStorage.removeItem(ATTEMPTS_KEY);
}

export function formatLockout(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** Mensajes genéricos en español: no revelan si el correo existe. */
export function friendlyAuthError(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)).toLowerCase();
  if (msg.includes('invalid login') || msg.includes('invalid credentials')) return 'Correo o contraseña incorrectos.';
  if (msg.includes('email not confirmed')) return 'Debe confirmar su correo antes de ingresar. Revise su bandeja de entrada.';
  if (msg.includes('rate limit') || msg.includes('too many')) return 'Demasiados intentos. Espere unos minutos e inténtelo de nuevo.';
  if (msg.includes('already registered') || msg.includes('already been registered')) return 'No se pudo crear la cuenta con ese correo.';
  if (msg.includes('weak') || msg.includes('password should')) return 'La contraseña no cumple los requisitos de seguridad.';
  if (msg.includes('network') || msg.includes('failed to fetch')) return 'Sin conexión con el servidor. Revise su internet.';
  return 'No se pudo completar la operación. Inténtelo de nuevo.';
}
