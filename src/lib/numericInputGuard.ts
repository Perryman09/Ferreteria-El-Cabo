/**
 * Validación global de campos numéricos (input type="number"):
 * - Al enfocar se selecciona el contenido, así escribir reemplaza el 0 en lugar de producir "01".
 * - Se eliminan ceros a la izquierda ("01" -> "1").
 * - En campos enteros (step entero o sin step) no se admiten decimales.
 * - Se bloquean "e", "+" y el signo "-" cuando el mínimo es 0 o mayor.
 */

const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

function isNumberInput(el: EventTarget | null): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.type === 'number';
}

function isIntegerField(el: HTMLInputElement): boolean {
  const step = el.getAttribute('step');
  if (step === null || step === '') return true;
  if (step === 'any') return false;
  const n = Number(step);
  return Number.isFinite(n) && Number.isInteger(n);
}

function disallowsNegative(el: HTMLInputElement): boolean {
  const min = el.getAttribute('min');
  return min !== null && min !== '' && Number(min) >= 0;
}

/** Cambia el valor sin pasar por el rastreador de React para que onChange se siga disparando. */
function setRawValue(el: HTMLInputElement, value: string) {
  if (nativeValueSetter) nativeValueSetter.call(el, value);
  else el.value = value;
}

function sanitize(el: HTMLInputElement) {
  const raw = el.value;
  if (raw === '') return;
  let next = raw;
  if (isIntegerField(el) && /[.,]/.test(next)) {
    next = next.split(/[.,]/)[0] || '0';
  }
  // Quita ceros a la izquierda conservando "0" y "0.xx"
  next = next.replace(/^(-?)0+(?=\d)/, '$1');
  if (next !== raw) setRawValue(el, next);
}

export function installNumericInputGuard() {
  if (typeof document === 'undefined') return;

  document.addEventListener(
    'focusin',
    (e) => {
      const el = e.target;
      if (!isNumberInput(el)) return;
      // Seleccionar el contenido hace que el primer dígito reemplace el 0
      window.setTimeout(() => {
        try {
          el.select();
        } catch {
          /* algunos navegadores no permiten select() en number */
        }
      }, 0);
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (e) => {
      const el = e.target;
      if (!isNumberInput(el)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'e' || e.key === 'E' || e.key === '+') {
        e.preventDefault();
        return;
      }
      if (e.key === '-' && disallowsNegative(el)) {
        e.preventDefault();
        return;
      }
      if ((e.key === '.' || e.key === ',' || e.key === 'Decimal') && isIntegerField(el)) {
        e.preventDefault();
      }
    },
    true,
  );

  // En fase de captura: corre antes que el onChange de React y le entrega el valor ya limpio
  document.addEventListener(
    'input',
    (e) => {
      const el = e.target;
      if (isNumberInput(el)) sanitize(el);
    },
    true,
  );
}
