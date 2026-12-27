import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

/**
 * Lector de códigos por imagen. Safari en iPhone no trae uno propio, así que se usa ZXing (WebAssembly),
 * servido desde la misma app. Este archivo se importa solo al abrir la cámara para no cargar la PC.
 */
const ready = prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
  fireImmediately: true,
});

const OPTIONS: ReaderOptions = {
  formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'ITF', 'Codabar', 'QRCode'],
  tryHarder: true,
  maxNumberOfSymbols: 4,
};

export async function prepareReader(): Promise<void> {
  await ready;
}

/** Lee la imagen y devuelve el código más cercano al centro, o null. */
export async function readCenterCode(image: ImageData): Promise<string | null> {
  const found = (await readBarcodes(image, OPTIONS)).filter((r) => r.isValid && r.text);
  const cx = image.width / 2;
  const cy = image.height / 2;
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const r of found) {
    const { topLeft: a, bottomRight: b } = r.position;
    const distance = Math.hypot((a.x + b.x) / 2 - cx, (a.y + b.y) / 2 - cy);
    if (distance < bestDistance) {
      bestDistance = distance;
      // ZXing entrega los UPC-A como EAN-13 con un 0 delante; el lector USB los manda sin ese 0
      best = r.format === 'EAN13' && r.text.startsWith('0') ? r.text.slice(1) : r.text;
    }
  }
  return best;
}
