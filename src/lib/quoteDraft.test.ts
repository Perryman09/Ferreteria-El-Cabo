import { beforeEach, expect, it, vi } from 'vitest';
import { EMPTY_QUOTE_FIELDS, quoteFingerprint, readQuoteDraft, writeQuoteDraft, type QuoteDraft } from './quoteDraft';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
beforeEach(() => store.clear());

const base: QuoteDraft = { ...EMPTY_QUOTE_FIELDS, open: true, searchQ: '', editingQuote: null, baseline: quoteFingerprint(EMPTY_QUOTE_FIELDS) };

it('conserva lo escrito y lo separa por usuario', () => {
  const d = { ...base, customerName: 'Ana', open: false };
  writeQuoteDraft('u1', d);
  expect(readQuoteDraft('u1')).toEqual(d);
  expect(readQuoteDraft('u2')).toBeNull();
});

it('no guarda un formulario sin cambios y borra el anterior', () => {
  writeQuoteDraft('u1', { ...base, notes: 'obra' });
  writeQuoteDraft('u1', base);
  expect(readQuoteDraft('u1')).toBeNull();
});

it('ignora un borrador dañado', () => {
  store.set('fec_quote_draft:u1', '{mal');
  expect(readQuoteDraft('u1')).toBeNull();
});
