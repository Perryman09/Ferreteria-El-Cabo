import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Circle, Database, Eye, EyeOff, KeyRound, Loader2, LogIn, Mail, ShieldCheck, UserPlus,  } from 'lucide-react';
import { logoMain as logo } from '@/assets/logos';
import {
  checkPassword,
  clearFailedAttempts,
  formatLockout,
  friendlyAuthError,
  lockoutSecondsLeft,
  registerFailedAttempt,
  validateEmail,
} from '@/lib/authSecurity';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { useApp } from '@/context/AppContext';

const REMEMBER_KEY = 'pos.login-email';

type LoginMode = 'signin' | 'signup' | 'reset';

export function LoginPage() {
  const { enterLocalMode, refreshAll, authError } = useApp();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [resetMode, setResetMode] = useState(false);
  const [email, setEmail] = useState(() => localStorage.getItem(REMEMBER_KEY) ?? '');
  const [remember, setRemember] = useState(() => Boolean(localStorage.getItem(REMEMBER_KEY)));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [lockLeft, setLockLeft] = useState(() => lockoutSecondsLeft());

  // El modo local (sin contraseña) solo se ofrece para evaluar o cuando no hay Supabase configurado
  const localModeAllowed = !isSupabaseConfigured || import.meta.env.DEV;
  const effectiveMode: LoginMode = resetMode ? 'reset' : mode;

  // Cuenta regresiva del bloqueo por intentos fallidos
  useEffect(() => {
    if (lockLeft <= 0) return undefined;
    const id = window.setInterval(() => setLockLeft(lockoutSecondsLeft()), 1000);
    return () => window.clearInterval(id);
  }, [lockLeft]);

  const pwCheck = useMemo(() => checkPassword(password, email), [password, email]);
  const emailError = touched.email ? validateEmail(email) : null;
  const nameError = touched.name && mode === 'signup' && fullName.trim().length < 3 ? 'Ingrese su nombre y apellido.' : null;
  const passwordError =
    touched.password && effectiveMode === 'signin' && password.length === 0
      ? 'Ingrese su contraseña.'
      : touched.password && effectiveMode === 'signup' && !pwCheck.ok
        ? 'La contraseña no cumple los requisitos.'
        : null;
  const confirmError = touched.confirm && effectiveMode === 'signup' && confirm !== password ? 'Las contraseñas no coinciden.' : null;

  const switchMode = (next: 'signin' | 'signup') => {
    setMode(next);
    setResetMode(false);
    setError(null);
    setMessage(null);
    setTouched({});
    setPassword('');
    setConfirm('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSupabaseConfigured || busy) return;
    setError(null);
    setMessage(null);
    setTouched({ email: true, password: true, name: true, confirm: true });

    const emailMsg = validateEmail(email);
    if (emailMsg) {
      setError(emailMsg);
      return;
    }

    if (effectiveMode === 'reset') {
      setBusy(true);
      try {
        await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
      } catch {
        /* se responde igual para no revelar si el correo existe */
      } finally {
        setBusy(false);
      }
      setMessage('Si el correo está registrado, recibirá un enlace para restablecer su contraseña.');
      return;
    }

    if (effectiveMode === 'signin') {
      const left = lockoutSecondsLeft();
      if (left > 0) {
        setLockLeft(left);
        setError(`Demasiados intentos fallidos. Espere ${formatLockout(left)} para volver a intentar.`);
        return;
      }
      if (!password) {
        setError('Ingrese su contraseña.');
        return;
      }
    } else {
      if (fullName.trim().length < 3) {
        setError('Ingrese su nombre y apellido.');
        return;
      }
      if (!pwCheck.ok) {
        setError('La contraseña no cumple los requisitos de seguridad.');
        return;
      }
      if (confirm !== password) {
        setError('Las contraseñas no coinciden.');
        return;
      }
    }

    setBusy(true);
    try {
      if (effectiveMode === 'signin') {
        const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (err) {
          const res = registerFailedAttempt();
          setLockLeft(lockoutSecondsLeft());
          const base = friendlyAuthError(err);
          setError(
            res.lockSeconds > 0
              ? `${base} Acceso bloqueado por ${formatLockout(res.lockSeconds)}.`
              : res.attemptsLeft > 0 && res.attemptsLeft <= 2
                ? `${base} Le quedan ${res.attemptsLeft} intento(s) antes del bloqueo temporal.`
                : base,
          );
          setPassword('');
          return;
        }
        clearFailedAttempts();
        if (remember) localStorage.setItem(REMEMBER_KEY, email.trim());
        else localStorage.removeItem(REMEMBER_KEY);
        await refreshAll();
      } else {
        const { error: err } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim() } },
        });
        if (err) throw err;
        setMessage(
          'Cuenta creada. Si se solicita, confirme su correo. El primer usuario queda como Administrador; los siguientes requieren activación por un administrador.',
        );
        setPassword('');
        setConfirm('');
        await refreshAll();
      }
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const passwordInputProps = {
    type: showPassword ? 'text' : 'password',
    onKeyUp: (ev: React.KeyboardEvent) => setCapsOn(ev.getModifierState('CapsLock')),
    onKeyDown: (ev: React.KeyboardEvent) => setCapsOn(ev.getModifierState('CapsLock')),
    onBlur: () => setCapsOn(false),
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4 lg:p-6">
      <BentoGrid className="grid w-full max-w-[440px] gap-4">
        {/* Tarjeta de autenticación */}
        <BentoCard largeRadius className="flex flex-col justify-center p-7">
          <div className="mb-5 text-center">
            <img src={logo} alt="Ferretería El Cabo" className="mx-auto h-28 w-28 rounded-2xl object-cover" />
            <h2 className="mt-3 text-xl font-bold tracking-tight">Ferretería El Cabo</h2>
            <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Acceso de operadores
            </p>
          </div>

          {(error || authError) && (
            <div
              className="mb-4 rounded-xl border px-3.5 py-2.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
              role="alert"
            >
              {error ?? authError}
            </div>
          )}

          {message && (
            <div
              className="mb-4 rounded-xl border px-3.5 py-2.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
            >
              {message}
            </div>
          )}

          {isSupabaseConfigured ? (
            <form onSubmit={handleSubmit} className="space-y-3.5" noValidate autoComplete="on">
              {!resetMode && (
                <PillTabs
                  layoutId="login-auth-tabs"
                  className="grid w-full grid-cols-2"
                  value={mode}
                  onChange={switchMode}
                  options={[
                    { value: 'signin', label: 'Iniciar sesión' },
                    { value: 'signup', label: 'Crear cuenta' },
                  ]}
                />
              )}
              {resetMode && (
                <div>
                  <div className="text-sm font-bold">Restablecer contraseña</div>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Escriba su correo y le enviaremos un enlace para crear una nueva contraseña.
                  </p>
                </div>
              )}

              {effectiveMode === 'signup' && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--ink-muted)' }} htmlFor="login-name">
                    Nombre del operador
                  </label>
                  <input
                    id="login-name"
                    className="field-input"
                    autoComplete="name"
                    maxLength={80}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                    placeholder="Nombre y apellido"
                    aria-invalid={Boolean(nameError)}
                  />
                  {nameError && <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--danger-ink)' }}>{nameError}</p>}
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--ink-muted)' }} htmlFor="login-email">
                  Correo electrónico
                </label>
                <div className="relative">
                  <Mail size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" style={{ color: 'var(--ink-muted)' }} />
                  <input
                    id="login-email"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    maxLength={254}
                    className="field-input pl-9"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                    placeholder="operador@ferreteriaelcabo.com"
                    aria-invalid={Boolean(emailError)}
                  />
                </div>
                {emailError && <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--danger-ink)' }}>{emailError}</p>}
              </div>

              {effectiveMode !== 'reset' && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--ink-muted)' }} htmlFor="login-password">
                    Contraseña
                  </label>
                  <div className="relative">
                    <KeyRound size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" style={{ color: 'var(--ink-muted)' }} />
                    <input
                      id="login-password"
                      {...passwordInputProps}
                      autoComplete={effectiveMode === 'signin' ? 'current-password' : 'new-password'}
                      maxLength={72}
                      className="field-input pr-10 pl-9"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={() => {
                        setCapsOn(false);
                        setTouched((t) => ({ ...t, password: true }));
                      }}
                      placeholder={effectiveMode === 'signup' ? 'Cree una contraseña segura' : 'Su contraseña'}
                      aria-invalid={Boolean(passwordError)}
                    />
                    <button
                      type="button"
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded-md p-1 opacity-70 hover:opacity-100"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  {capsOn && (
                    <p className="mt-1 flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--warn-ink)' }}>
                      <AlertTriangle size={13} /> Bloq Mayús está activado
                    </p>
                  )}
                  {passwordError && <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--danger-ink)' }}>{passwordError}</p>}

                  {effectiveMode === 'signup' && password.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      <div className="flex gap-1" aria-hidden="true">
                        {[0, 1, 2, 3].map((i) => (
                          <span
                            key={i}
                            className="h-1.5 flex-1 rounded-full"
                            style={{
                              backgroundColor:
                                i < pwCheck.score
                                  ? pwCheck.score <= 1
                                    ? 'var(--danger-ink)'
                                    : pwCheck.score === 2
                                      ? 'var(--warn-ink)'
                                      : 'var(--ok-ink)'
                                  : 'var(--border)',
                            }}
                          />
                        ))}
                      </div>
                      <div className="text-xs font-bold">Seguridad: {pwCheck.label}</div>
                      <ul className="grid gap-0.5 text-[11px] font-medium sm:grid-cols-2">
                        {pwCheck.rules.map((r) => (
                          <li key={r.text} className="flex items-center gap-1" style={{ color: r.ok ? 'var(--ok-ink)' : 'var(--ink-muted)' }}>
                            {r.ok ? <CheckCircle2 size={12} /> : <Circle size={12} />} {r.text}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {effectiveMode === 'signup' && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--ink-muted)' }} htmlFor="login-confirm">
                    Confirmar contraseña
                  </label>
                  <input
                    id="login-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    maxLength={72}
                    className="field-input"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, confirm: true }))}
                    placeholder="Repita la contraseña"
                    aria-invalid={Boolean(confirmError)}
                  />
                  {confirmError && <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--danger-ink)' }}>{confirmError}</p>}
                </div>
              )}

              {effectiveMode === 'signin' && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    Recordar mi correo
                  </label>
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 font-semibold underline"
                    onClick={() => {
                      setResetMode(true);
                      setError(null);
                      setMessage(null);
                    }}
                  >
                    ¿Olvidó su contraseña?
                  </button>
                </div>
              )}

              {lockLeft > 0 && effectiveMode === 'signin' && (
                <div
                  className="flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold"
                  style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
                  role="alert"
                >
                  <ShieldCheck size={15} /> Acceso bloqueado temporalmente. Intente de nuevo en {formatLockout(lockLeft)}.
                </div>
              )}

              <button
                type="submit"
                disabled={busy || (effectiveMode === 'signin' && lockLeft > 0)}
                className="btn btn-primary mt-1 w-full py-2.5"
              >
                {busy ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : effectiveMode === 'signin' ? (
                  <LogIn size={15} />
                ) : effectiveMode === 'signup' ? (
                  <UserPlus size={15} />
                ) : (
                  <Mail size={15} />
                )}
                {busy
                  ? 'Procesando...'
                  : effectiveMode === 'signin'
                    ? 'Entrar al sistema'
                    : effectiveMode === 'signup'
                      ? 'Registrar cuenta'
                      : 'Enviar enlace'}
              </button>

              {resetMode && (
                <button
                  type="button"
                  className="w-full cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold underline"
                  onClick={() => {
                    setResetMode(false);
                    setError(null);
                    setMessage(null);
                  }}
                >
                  Volver a iniciar sesión
                </button>
              )}
            </form>
          ) : !import.meta.env.DEV ? (
            <div
              className="rounded-lg border p-3 text-sm font-semibold"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              Este despliegue no está conectado a Supabase: faltan las variables VITE_SUPABASE_URL y
              VITE_SUPABASE_ANON_KEY. Agréguelas en Vercel y vuelva a desplegar.
            </div>
          ) : null}

          {localModeAllowed && (
            <div className="mt-5 border-t pt-4" style={{ borderColor: 'var(--divider)' }}>
              <button type="button" className="btn btn-primary w-full py-2.5" onClick={() => void enterLocalMode()}>
                <Database size={15} />
                Entrar en modo local (IndexedDB)
              </button>
            </div>
          )}
        </BentoCard>
      </BentoGrid>
    </main>
  );
}
