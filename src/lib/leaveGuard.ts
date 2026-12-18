/**
 * Aviso al salir de un módulo con trabajo sin guardar (p. ej. una compra en borrador).
 * La página registra un mensaje; el menú lateral lo consulta antes de navegar.
 */
let current: { title: string; message: string } | null = null;

export function setLeaveGuard(guard: { title: string; message: string } | null): void {
  current = guard;
}

export function getLeaveGuard(): { title: string; message: string } | null {
  return current;
}
