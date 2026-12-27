import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';

/**
 * Enlace celular → PC por Supabase Realtime (broadcast). No guarda nada en la base.
 * El canal lleva una clave aleatoria de 128 bits que solo conoce quien leyó el QR de la PC.
 */
export interface ScanOutcome {
  ok: boolean;
  text: string;
}

export type PhoneLinkStatus = 'connecting' | 'online' | 'offline';

const PC_KEY = 'fec.pc-scan-link';
const PHONE_KEY = 'fec.phone-scan-link';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // almacenamiento bloqueado: la vinculación dura solo mientras la página siga abierta
  }
}

export const getPcLink = () => read(PC_KEY);
export const setPcLink = (id: string | null) => write(PC_KEY, id);
export const getPhoneLink = () => read(PHONE_KEY);
export const setPhoneLink = (id: string | null) => write(PHONE_KEY, id);

// Un canal del mismo nombre no se puede volver a abrir hasta que el anterior termine de cerrarse.
let closing: Promise<unknown> = Promise.resolve();

function openChannel(
  linkId: string,
  setup: (channel: RealtimeChannel) => void,
  onStatus: (online: boolean) => void,
): { current: () => RealtimeChannel | null; close: () => void } {
  let cancelled = false;
  let channel: RealtimeChannel | null = null;
  void closing.then(() => {
    if (cancelled) return;
    channel = supabase.channel(`escaner-${linkId}`, { config: { broadcast: { self: false } } });
    setup(channel);
    channel.subscribe((status) => {
      if (!cancelled) onStatus(status === 'SUBSCRIBED');
    });
  });
  return {
    current: () => channel,
    close: () => {
      cancelled = true;
      const old = channel;
      if (old) closing = closing.then(() => supabase.removeChannel(old)).catch(() => undefined);
    },
  };
}

/** Lado PC: recibe códigos y contesta qué pasó con cada uno. */
export function receiveScans(
  linkId: string,
  onScan: (code: string) => ScanOutcome,
  onPhoneSeen: () => void,
  onStatus: (online: boolean) => void,
): () => void {
  const answered = new Map<string, ScanOutcome>();
  const reply = (id: string, body: object) =>
    void link.current()?.send({ type: 'broadcast', event: 'reply', payload: { id, ...body } });

  const link = openChannel(
    linkId,
    (channel) => {
      channel
        .on('broadcast', { event: 'hello' }, ({ payload }) => {
          onPhoneSeen();
          reply(String(payload?.id ?? ''), document.hidden ? { hidden: true } : { ok: true, text: '' });
        })
        .on('broadcast', { event: 'scan' }, ({ payload }) => {
          const id = payload?.id;
          const code = payload?.code;
          if (typeof id !== 'string' || typeof code !== 'string' || !code.trim() || code.length > 80) return;
          onPhoneSeen();
          // Con varias pestañas abiertas solo actúa la que está a la vista; así no se agrega dos veces.
          if (document.hidden) {
            reply(id, { hidden: true });
            return;
          }
          let outcome = answered.get(id);
          if (!outcome) {
            outcome = onScan(code.trim());
            answered.set(id, outcome);
            if (answered.size > 50) answered.delete(answered.keys().next().value as string);
          }
          reply(id, outcome);
        });
    },
    (online) => {
      onStatus(online);
      // Avisa al celular que ya estaba esperando
      if (online && !document.hidden) reply('', {});
    },
  );
  const onVisible = () => {
    if (!document.hidden) reply('', {});
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    link.close();
  };
}

const REPLY_TIMEOUT_MS = 5000;

export interface PhoneSender {
  send: (code: string) => Promise<ScanOutcome>;
  close: () => void;
}

/** Lado celular: manda códigos y espera la respuesta de la PC. */
export function connectToPc(linkId: string, onStatus: (status: PhoneLinkStatus) => void): PhoneSender {
  const waiting = new Map<string, (r: { ok?: boolean; text?: string; hidden?: boolean }) => void>();

  const ask = (event: 'hello' | 'scan', body: object): Promise<ScanOutcome> =>
    new Promise((resolve) => {
      const channel = link.current();
      if (!channel) {
        resolve({ ok: false, text: 'Aún se está conectando con la PC. Escanee de nuevo.' });
        return;
      }
      const id = crypto.randomUUID();
      let hidden = false;
      const finish = (outcome: ScanOutcome) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(outcome);
      };
      const timer = setTimeout(
        () =>
          finish({
            ok: false,
            text: hidden
              ? 'El sistema está minimizado o en otra pestaña en la PC. Déjelo a la vista y escanee de nuevo.'
              : 'La PC no respondió. Antes de repetir, revise en la PC si el producto ya se agregó.',
          }),
        REPLY_TIMEOUT_MS,
      );
      waiting.set(id, (r) => {
        if (r.hidden) hidden = true;
        else finish({ ok: r.ok === true, text: r.text ?? '' });
      });
      void channel.send({ type: 'broadcast', event, payload: { id, ...body } });
    });

  const link = openChannel(
    linkId,
    (channel) => {
      channel.on('broadcast', { event: 'reply' }, ({ payload }) => {
        if (!payload?.hidden) onStatus('online');
        waiting.get(String(payload?.id))?.(payload);
      });
    },
    (online) => {
      if (!online) {
        onStatus('offline');
        return;
      }
      void ask('hello', {}).then((r) => {
        if (!r.ok) onStatus('offline');
      });
    },
  );

  return { send: (code) => ask('scan', { code }), close: link.close };
}
