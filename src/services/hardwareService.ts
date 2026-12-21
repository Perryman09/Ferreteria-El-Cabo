export type DrawerTransport = 'webserial' | 'qz' | 'none';
export type DrawerPin = 2 | 5;

export interface HardwareConfig {
  transport: DrawerTransport;
  pin: DrawerPin;
  baudRate: 9600 | 19200 | 38400 | 115200;
  qzPrinterName: string;
  autoPrintReceipt: boolean;
}

export interface DrawerKickResult {
  ok: boolean;
  transport: DrawerTransport;
  elapsedMs: number;
  message?: string;
}

const STORAGE_KEY = 'elcabo_hardware_v1';

// ESC @ (init) + ESC p m t1 t2 (pulso RJ11 CAJA 3 en impresora térmica 3nStar RPT004).
export const ESC_POS_DRAWER_PIN_2 = new Uint8Array([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa]);
export const ESC_POS_DRAWER_PIN_5 = new Uint8Array([0x1b, 0x40, 0x1b, 0x70, 0x01, 0x19, 0xfa]);

const DEFAULT_CONFIG: HardwareConfig = {
  transport: 'none',
  pin: 2,
  baudRate: 9600,
  qzPrinterName: '3nStar RPT004',
  autoPrintReceipt: true,
};

let activeSerialPort: SerialPort | null = null;
let qzSecurityConfigured = false;

export function getHardwareConfig(): HardwareConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<HardwareConfig>;
    return {
      transport: parsed.transport === 'webserial' || parsed.transport === 'qz' ? parsed.transport : 'none',
      pin: parsed.pin === 5 ? 5 : 2,
      baudRate: parsed.baudRate && [9600, 19200, 38400, 115200].includes(parsed.baudRate) ? parsed.baudRate : 9600,
      qzPrinterName: typeof parsed.qzPrinterName === 'string' && parsed.qzPrinterName.trim() ? parsed.qzPrinterName.trim() : '3nStar RPT004',
      autoPrintReceipt: parsed.autoPrintReceipt ?? true,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveHardwareConfig(patch: Partial<HardwareConfig>): HardwareConfig {
  const next = { ...getHardwareConfig(), ...patch };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.serial);
}

export function getEscPosPulse(pin: DrawerPin): Uint8Array {
  return pin === 5 ? ESC_POS_DRAWER_PIN_5 : ESC_POS_DRAWER_PIN_2;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function pairWebSerialPort(baudRate?: HardwareConfig['baudRate']): Promise<boolean> {
  if (!navigator.serial) throw new Error('Este navegador no soporta Web Serial (use Chrome o Edge en escritorio).');
  const port = await navigator.serial.requestPort();
  if (activeSerialPort && activeSerialPort !== port) {
    try {
      await activeSerialPort.close();
    } catch {
      // Ignorar cierre de puerto previo desconectado.
    }
  }
  const rate = baudRate ?? getHardwareConfig().baudRate;
  if (!port.writable) {
    await port.open({ baudRate: rate });
  }
  activeSerialPort = port;
  saveHardwareConfig({ transport: 'webserial', baudRate: rate });
  return true;
}

async function resolveSerialPort(baudRate: number): Promise<SerialPort> {
  if (!navigator.serial) throw new Error('Web Serial no disponible en este navegador.');
  if (activeSerialPort && activeSerialPort.writable) return activeSerialPort;
  const ports = await navigator.serial.getPorts();
  if (ports.length === 0) {
    throw new Error('Impresora serial no vinculada. Vincúlela en Configuración de Hardware.');
  }
  const port = ports[0];
  if (!port.writable) {
    await port.open({ baudRate });
  }
  activeSerialPort = port;
  return port;
}

async function kickViaWebSerial(pin: DrawerPin, baudRate: number): Promise<void> {
  const port = await resolveSerialPort(baudRate);
  if (!port.writable) throw new Error('El puerto serial no permite escritura.');
  const writer = port.writable.getWriter();
  try {
    await writer.write(getEscPosPulse(pin));
  } finally {
    writer.releaseLock();
  }
}

async function loadQz() {
  const mod = await import('qz-tray');
  const qz = mod.default;
  if (!qzSecurityConfigured) {
    // Modo local sin certificado firmado (el usuario autoriza localhost/dominio en QZ Tray).
    qz.security.setCertificatePromise((resolve) => resolve());
    qz.security.setSignaturePromise(() => (resolve) => resolve());
    qzSecurityConfigured = true;
  }
  return qz;
}

export async function listQzPrinters(): Promise<string[]> {
  const qz = await loadQz();
  if (!qz.websocket.isActive()) {
    await qz.websocket.connect({ retries: 1, delay: 1 });
  }
  const found = await qz.printers.find();
  return Array.isArray(found) ? found : [found];
}

async function kickViaQz(pin: DrawerPin, printerName: string): Promise<void> {
  const qz = await loadQz();
  if (!qz.websocket.isActive()) {
    await qz.websocket.connect({ retries: 1, delay: 1 });
  }
  const target = printerName.trim() || (await qz.printers.getDefault());
  const cfg = qz.configs.create(target);
  const hex = bytesToHex(getEscPosPulse(pin));
  await qz.print(cfg, [{ type: 'raw', format: 'hex', data: hex }]);
}

/**
 * Envía el pulso binario ESC/POS de apertura de la gaveta CAJA 3.
 * Nunca lanza excepción al flujo de venta para no revertir un cobro ya confirmado en base de datos;
 * devuelve ok=false con detalle para notificar al cajero y auditar si falló el periférico.
 */
export async function kickCashDrawer(pinOverride?: DrawerPin): Promise<DrawerKickResult> {
  const t0 = performance.now();
  const cfg = getHardwareConfig();
  const pin = pinOverride ?? cfg.pin;

  if (cfg.transport === 'none') {
    return {
      ok: false,
      transport: 'none',
      elapsedMs: Math.round(performance.now() - t0),
      message: 'Gaveta CAJA 3 en modo sin periférico. Configure WebSerial o QZ Tray para disparo físico.',
    };
  }

  try {
    if (cfg.transport === 'webserial') {
      await kickViaWebSerial(pin, cfg.baudRate);
    } else {
      await kickViaQz(pin, cfg.qzPrinterName);
    }
    return {
      ok: true,
      transport: cfg.transport,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      ok: false,
      transport: cfg.transport,
      elapsedMs: Math.round(performance.now() - t0),
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

const PX_PER_MM = 96 / 25.4;
const PRINT_PAGE_STYLE_ID = 'thermal-page-size';

/**
 * Alto real del ticket en mm. «@page { size: 80mm auto }» no lo respeta Chrome y usa el papel
 * del controlador (p. ej. 80 × 297 mm): un ticket largo se parte en varias hojas y la
 * impresora corta en medio. Se mide el ticket y se fija una sola hoja de ese alto.
 */
function measureReceiptHeightMm(): number | null {
  const host = document.getElementById('printable-receipt');
  if (!host) return null;
  const prev = host.getAttribute('style');
  host.setAttribute('style', 'display:block;position:absolute;left:-10000px;top:0;width:80mm;visibility:hidden;');
  const paper = host.querySelector<HTMLElement>('.receipt-printable') ?? host;
  const heightPx = paper.scrollHeight;
  if (prev === null) host.removeAttribute('style');
  else host.setAttribute('style', prev);
  if (!heightPx) return null;
  // En pantalla el margen inferior es 6 mm y al imprimir 3 mm: los 3 mm restantes son la holgura,
  // así la hoja (y el corte) termina justo debajo de las rayitas del folio.
  return Math.ceil(heightPx / PX_PER_MM);
}

export function triggerThermalPrint(): void {
  if (typeof window === 'undefined') return;
  requestAnimationFrame(() => {
    const heightMm = measureReceiptHeightMm();
    let style: HTMLStyleElement | null = null;
    if (heightMm) {
      document.getElementById(PRINT_PAGE_STYLE_ID)?.remove();
      style = document.createElement('style');
      style.id = PRINT_PAGE_STYLE_ID;
      style.textContent = `@page { size: 80mm ${Math.max(heightMm, 60)}mm; margin: 0mm; }`;
      document.head.appendChild(style);
    }
    window.print();
    // window.print() bloquea hasta cerrar el diálogo; luego se quita el tamaño fijado.
    style?.remove();
  });
}
