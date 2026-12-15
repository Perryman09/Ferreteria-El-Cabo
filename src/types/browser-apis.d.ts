interface SerialPortRequestOptions {
  filters?: Array<{ usbVendorId?: number; usbProductId?: number }>;
}

interface SerialOptions {
  baudRate: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: 'none' | 'even' | 'odd';
  flowControl?: 'none' | 'hardware';
}

interface SerialPort {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: SerialOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}

interface Serial {
  getPorts(): Promise<SerialPort[]>;
  requestPort(options?: SerialPortRequestOptions): Promise<SerialPort>;
}

interface Navigator {
  readonly serial?: Serial;
}

declare module 'qz-tray' {
  interface QzWebsocket {
    connect(options?: { retries?: number; delay?: number }): Promise<void>;
    disconnect(): Promise<void>;
    isActive(): boolean;
  }
  interface QzPrinters {
    find(query?: string): Promise<string | string[]>;
    getDefault(): Promise<string>;
  }
  interface QzConfigs {
    create(printer: string, options?: Record<string, unknown>): unknown;
  }
  interface QzSecurity {
    setCertificatePromise(fn: (resolve: (cert?: string) => void) => void): void;
    setSignaturePromise(fn: (toSign: string) => (resolve: (sig?: string) => void) => void): void;
  }
  interface QzApi {
    websocket: QzWebsocket;
    printers: QzPrinters;
    configs: QzConfigs;
    security: QzSecurity;
    print(config: unknown, data: Array<Record<string, unknown>>): Promise<void>;
  }
  const qz: QzApi;
  export default qz;
}
