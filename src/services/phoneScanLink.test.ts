import { beforeEach, expect, test, vi } from 'vitest';

type Handler = (m: { payload: Record<string, unknown> }) => void;

const { channels, fakeSupabase } = vi.hoisted(() => {
  // Canales simulados: lo que manda uno les llega a los demás con el mismo nombre, como en Realtime
  const channels = new Set<{ topic: string; handlers: Map<string, Handler> }>();
  const fakeSupabase = {
    channel(topic: string) {
      const self = { topic, handlers: new Map<string, Handler>() };
      const api = {
        self,
        on: (_t: string, { event }: { event: string }, cb: Handler) => (self.handlers.set(event, cb), api),
        subscribe: (cb: (s: string) => void) => (channels.add(self), queueMicrotask(() => cb('SUBSCRIBED')), api),
        send: async ({ event, payload }: { event: string; payload: Record<string, unknown> }) => {
          for (const c of channels) if (c !== self && c.topic === topic) c.handlers.get(event)?.({ payload });
        },
      };
      return api;
    },
    removeChannel: async (api: { self: never }) => channels.delete(api.self),
  };
  return { channels, fakeSupabase };
});
vi.mock('@/lib/supabase', () => ({ supabase: fakeSupabase }));

import { connectToPc, receiveScans } from './phoneScanLink';

const doc = { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined };
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  channels.clear();
  doc.hidden = false;
  vi.stubGlobal('document', doc);
});

test('el código llega a la PC una vez y el celular recibe el resultado', async () => {
  const onScan = vi.fn((code: string) => ({ ok: true, text: `Agregado ${code}` }));
  const seen = vi.fn();
  receiveScans('a', onScan, seen, () => undefined);
  await settle();
  const status = vi.fn();
  const phone = connectToPc('a', status);
  await settle();
  expect(seen).toHaveBeenCalled();
  expect(status).toHaveBeenLastCalledWith('online');
  expect(await phone.send('7501206683835')).toEqual({ ok: true, text: 'Agregado 7501206683835' });
  expect(onScan).toHaveBeenCalledTimes(1);
});

test('otra vinculación no recibe nada, y la PC minimizada no agrega', async () => {
  const other = vi.fn(() => ({ ok: true, text: '' }));
  const mine = vi.fn(() => ({ ok: true, text: '' }));
  receiveScans('otra', other, () => undefined, () => undefined);
  receiveScans('b', mine, () => undefined, () => undefined);
  await settle();
  const phone = connectToPc('b', () => undefined);
  await settle();
  doc.hidden = true;
  vi.useFakeTimers();
  const pending = phone.send('ABR-0030');
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  const result = await pending;
  expect(result.ok).toBe(false);
  expect(result.text).toContain('minimizado');
  expect(mine).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});
