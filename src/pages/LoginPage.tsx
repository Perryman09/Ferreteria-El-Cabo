import { useState } from 'react';
import { Coins, Database, Hammer, LogIn, Printer, ScanBarcode, ShieldCheck, UserPlus, Vault } from 'lucide-react';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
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
    <main className="flex min-h-screen items-center justify-center p-4 lg:p-6">
      <BentoGrid className="grid w-full max-w-[920px] gap-4 lg:grid-cols-12">
        {/* Panel lateral Fintech Hero con arquitectura y hardware */}
        <BentoCard hero className="flex flex-col justify-between p-7 lg:col-span-6">
          <div>
            <div className="flex items-center gap-3">
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border"
                style={{
                  borderColor: 'rgba(255,255,255,0.16)',
                  backgroundColor: 'rgba(255,255,255,0.1)',
                }}
              >
                <Hammer size={20} strokeWidth={2.2} />
              </div>
              <div>
                <div className="text-lg font-bold tracking-tight">Ferretería El Cabo</div>
                <div className="text-xs" style={{ color: 'var(--hero-muted)' }}>
                  Plataforma POS, Control de Caja e Inventario
                </div>
              </div>
            </div>

            <h1 className="mt-6 text-2xl font-bold leading-snug tracking-tight">
              Operación ferretera de precisión con control exacto de sencillo y trazabilidad Kardex.
            </h1>

            <div className="mt-6 grid gap-3 sm:grid-cols-2 text-xs">
              <div
                className="rounded-2xl border p-3"
                style={{ borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(255,255,255,0.04)' }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <ScanBarcode size={14} style={{ color: '#34d399' }} /> Lector 3nStar HID
                </div>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
                  Escaneo global sub-150 ms y búsqueda por medidas o fracciones.
                </p>
              </div>

              <div
                className="rounded-2xl border p-3"
                style={{ borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(255,255,255,0.04)' }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <Printer size={14} style={{ color: '#60a5fa' }} /> Térmica 80 mm
                </div>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
                  3nStar RPT004 con aislamiento de impresión de 74 mm en negro puro.
                </p>
              </div>

              <div
                className="rounded-2xl border p-3"
                style={{ borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(255,255,255,0.04)' }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <Vault size={14} style={{ color: '#fbbf24' }} /> Gaveta CAJA 3
                </div>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
                  Pulso RJ11 ESC/POS en cobros en efectivo y arqueo ciego Z.
                </p>
              </div>

              <div
                className="rounded-2xl border p-3"
                style={{ borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(255,255,255,0.04)' }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <Coins size={14} style={{ color: '#818cf8' }} /> Vuelto Óptimo DP
                </div>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
                  Algoritmo acotado por denominaciones reales disponibles en caja.
                </p>
              </div>
            </div>
          </div>

          <div
            className="mt-6 flex items-center gap-2 border-t pt-4 text-[11px]"
            style={{ borderColor: 'rgba(255,255,255,0.1)', color: 'var(--hero-muted)' }}
          >
            <ShieldCheck size={14} />
            <span>Arquitectura Serverless Supabase + Cola Offline Resiliente IndexedDB</span>
          </div>
        </BentoCard>

        {/* Tarjeta de autenticación */}
        <BentoCard largeRadius className="flex flex-col justify-center p-7 lg:col-span-6">
          <div className="mb-5">
            <h2 className="text-lg font-semibold tracking-tight">Acceso de Operadores</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
              Inicie sesión con su cuenta autorizada o evalúe localmente en este equipo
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
            <form onSubmit={handleSubmit} className="space-y-3.5">
              <PillTabs
                layoutId="login-auth-tabs"
                className="grid w-full grid-cols-2"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'signin', label: 'Iniciar sesión' },
                  { value: 'signup', label: 'Crear cuenta' },
                ]}
              />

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
              className="mb-5 space-y-2 rounded-2xl border p-4 text-xs"
              style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
            >
              <div className="font-semibold">Conexión a Supabase pendiente</div>
              <p className="leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                Ejecute <code>supabase/schema.sql</code> en su proyecto Supabase y configure{' '}
                <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> para sincronización multi-caja en la nube.
              </p>
            </div>
          )}

          <div className="mt-5 border-t pt-4" style={{ borderColor: 'var(--divider)' }}>
            <button type="button" className="btn btn-primary w-full py-2.5" onClick={() => void enterLocalMode()}>
              <Database size={15} />
              Entrar en modo local (IndexedDB)
            </button>
          </div>
        </BentoCard>
      </BentoGrid>
    </main>
  );
}
