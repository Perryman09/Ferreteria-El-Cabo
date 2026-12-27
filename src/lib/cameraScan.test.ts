import { expect, test } from 'vitest';
import { ScanConfirmer, buildLinkUrl, newLinkId, parseLinkUrl } from './cameraScan';

test('acepta un código solo tras dos lecturas iguales y no lo repite mientras siga a la vista', () => {
  const c = new ScanConfirmer();
  expect(c.feed('7501206683835', 0)).toBeNull();
  expect(c.feed('7501206683835', 100)).toBe('7501206683835');
  for (let t = 200; t < 5000; t += 100) expect(c.feed('7501206683835', t)).toBeNull();
});

test('una lectura errónea suelta no se acepta', () => {
  const c = new ScanConfirmer();
  expect(c.feed('7501206683835', 0)).toBeNull();
  expect(c.feed('1234', 100)).toBeNull();
  expect(c.feed('7501206683835', 200)).toBeNull();
  expect(c.feed('7501206683835', 300)).toBe('7501206683835');
});

test('el mismo producto se puede escanear otra vez al retirarlo y volver a apuntar', () => {
  const c = new ScanConfirmer();
  c.feed('ABR-0030', 0);
  expect(c.feed('ABR-0030', 100)).toBe('ABR-0030');
  expect(c.feed(null, 1000)).toBeNull();
  expect(c.feed('ABR-0030', 1500)).toBeNull();
  expect(c.feed('ABR-0030', 1600)).toBe('ABR-0030');
});

test('cuadros sin lectura entre dos lecturas iguales no impiden confirmar', () => {
  const c = new ScanConfirmer();
  c.feed('ABR-0030', 0);
  c.feed(null, 100);
  expect(c.feed('ABR-0030', 200)).toBe('ABR-0030');
});

test('ignora textos muy cortos', () => {
  const c = new ScanConfirmer();
  c.feed('12', 0);
  expect(c.feed('12', 100)).toBeNull();
});

test('el QR de vinculación se reconoce y un código cualquiera no', () => {
  const id = newLinkId();
  expect(parseLinkUrl(buildLinkUrl('https://ejemplo.com', id))).toBe(id);
  expect(parseLinkUrl('7501206683835')).toBeNull();
  expect(parseLinkUrl('https://ejemplo.com/#escaner=corto')).toBeNull();
});
