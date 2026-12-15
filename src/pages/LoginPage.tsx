import { useState } from 'react';
import { Database, LogIn, UserPlus } from 'lucide-react';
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
          'Cuenta creada en Supabase Auth. El primer usuario registrado queda activo como Administrador; los siguientes requieren activación.',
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
      <div
        className="w-full max-w-md rounded border p-6"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="mb-5 border-b pb-4" style={{ borderColor: 'var(--divider)' }}>
          <div className="text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
            [LOGO] BORRADOR VISUAL PENDIENTE DE MARCA
          </div>
          <h1 className="mt-1 text-xl font-bold">Ferretería El Cabo</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Sistema POS, Control de Caja CAJA 3 e Inventario Serverless
          </p>
        </div>

        {(error || authError) && (
          <div
            className="mb-4 rounded border px-3 py-2 text-xs font-semibold"
            style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
            role="alert"
          >
            {error ?? authError}
          </div>
        )}

        {message && (
          <div
            className="mb-4 rounded border px-3 py-2 text-xs font-semibold"
            style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
          >
            {message}
          </div>
        )}

        {isSupabaseConfigured ? (
          <form onSubmit={handleSubmit} className="space-y-3">
            {mode === 'signup' && (
              <div>
                <label className="mb-1 block text-xs font-semibold">Nombre completo *</label>
                <input
                  required
                  className="field-input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Nombre del operador"
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-semibold">Correo electrónico *</label>
              <input
                required
                type="email"
                className="field-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="usuario@dominio.com"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Contraseña *</label>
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

            <button type="submit" disabled={busy} className="btn btn-primary w-full">
              {mode === 'signin' ? <LogIn size={16} /> : <UserPlus size={16} />}
              {busy ? 'Procesando...' : mode === 'signin' ? 'Iniciar sesión' : 'Registrar usuario'}
            </button>

            <button
              type="button"
              className="btn w-full text-xs"
              onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
            >
              {mode === 'signin' ? 'Crear primera cuenta en Supabase' : 'Ya tengo cuenta, iniciar sesión'}
            </button>
          </form>
        ) : (
          <div
            className="mb-4 space-y-2 rounded border p-3 text-xs"
            style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
          >
            <div className="font-bold">Proyecto Supabase aún no configurado</div>
            <p style={{ color: 'var(--ink-muted)' }}>
              Para conectar la base de datos en la nube, ejecute <code>supabase/schema.sql</code> en el SQL Editor de Supabase y defina <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> en <code>.env.local</code> o Vercel.
            </p>
          </div>
        )}

        <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--divider)' }}>
          <button type="button" className="btn w-full" onClick={() => void enterLocalMode()}>
            <Database size={16} />
            Operar en modo local del navegador (IndexedDB)
          </button>
        </div>
      </div>
    </main>
  );
}
