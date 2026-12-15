import { useState } from 'react';
import { Database, Hammer, LogIn, UserPlus } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { useApp } from '@/context/AppContext';

export function LoginPage() {
  const { enterLocalMode, refreshAll, authError } = useApp();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSupabaseConfigured) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (mode === 'signin') {
        const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (err) throw err;
        await refreshAll();
      } else {
        const { error: err } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim() } },
        });
        if (err) throw err;
        setMessage(
          'Cuenta creada. El primer usuario queda activo como Administrador; los siguientes requieren activación.',
        );
        await refreshAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="surface-card w-full max-w-[400px] p-7">
        <div className="mb-6 flex items-center gap-3.5">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
          >
            <Hammer size={20} strokeWidth={2.2} />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Ferretería El Cabo</h1>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Punto de Venta, Caja e Inventario
            </p>
          </div>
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
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="pill-track w-full">
              <button
                type="button"
                className={`pill-tab flex-1 justify-center ${mode === 'signin' ? 'pill-tab-active' : ''}`}
                onClick={() => setMode('signin')}
              >
                Iniciar sesión
              </button>
              <button
                type="button"
                className={`pill-tab flex-1 justify-center ${mode === 'signup' ? 'pill-tab-active' : ''}`}
                onClick={() => setMode('signup')}
              >
                Crear cuenta
              </button>
            </div>

            {mode === 'signup' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Nombre del operador
                </label>
                <input
                  required
                  className="field-input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Nombre y apellido"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Correo electrónico
              </label>
              <input
                required
                type="email"
                className="field-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operador@ferreteriaelcabo.com"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Contraseña
              </label>
              <input
                required
                minLength={6}
                type="password"
                className="field-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 6 caracteres"
              />
            </div>

            <button type="submit" disabled={busy} className="btn btn-primary mt-1 w-full py-2.5">
              {mode === 'signin' ? <LogIn size={15} /> : <UserPlus size={15} />}
              {busy ? 'Accediendo...' : mode === 'signin' ? 'Entrar al sistema' : 'Registrar cuenta'}
            </button>
          </form>
        ) : (
          <div
            className="mb-5 space-y-2 rounded-xl border p-3.5 text-xs"
            style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
          >
            <div className="font-semibold">Conexión a Supabase pendiente</div>
            <p className="leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              Ejecute <code>supabase/schema.sql</code> en su proyecto Supabase y configure{' '}
              <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> para sincronización en la nube.
            </p>
          </div>
        )}

        <div className="mt-5 border-t pt-4" style={{ borderColor: 'var(--divider)' }}>
          <button type="button" className="btn w-full py-2.5" onClick={() => void enterLocalMode()}>
            <Database size={15} />
            Entrar en modo local (IndexedDB)
          </button>
        </div>
      </div>
    </main>
  );
}
