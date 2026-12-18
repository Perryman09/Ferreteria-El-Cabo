/** Comparación de marcas/categorías sin mayúsculas, tildes ni espacios extra («Truper» = «TRUPER »). */
export function taxonKey(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Busca en la descripción del producto una marca ya registrada (palabra completa).
 * «ALICATE ELECTRICISTA 8" 968 SURTEK» + marcas [Surtek, Truper] → Surtek. Prefiere la más larga.
 */
export function detectBrandInText<T extends { name: string }>(text: string, brands: T[]): T | null {
  const hay = ` ${taxonKey(text)} `;
  let best: T | null = null;
  let bestLen = 0;
  for (const b of brands) {
    const k = taxonKey(b.name);
    if (k.length < 3) continue;
    if (hay.includes(` ${k} `) && k.length > bestLen) {
      best = b;
      bestLen = k.length;
    }
  }
  return best;
}

/** ¿El nombre ya existe en la lista? (para avisar «Marca nueva: X» antes de crearla). */
export function taxonExists(name: string, list: Array<{ name: string }>): boolean {
  const k = taxonKey(name);
  return !k || list.some((x) => taxonKey(x.name) === k);
}
