import { expect, test } from 'vitest';
import { getLeaveGuard, setLeaveGuard } from './leaveGuard';

test('registra y limpia el aviso de salida', () => {
  expect(getLeaveGuard()).toBeNull();
  setLeaveGuard({ title: 'Compra sin guardar', message: 'x' });
  expect(getLeaveGuard()?.title).toBe('Compra sin guardar');
  setLeaveGuard(null);
  expect(getLeaveGuard()).toBeNull();
});
