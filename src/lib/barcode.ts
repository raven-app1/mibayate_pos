export interface CodeMatchable {
  barcode?: string | number | null;
  sku?: string | number | null;
}

export function normalizeCode(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .toUpperCase();
}

export function barcodeCandidates(raw: unknown): string[] {
  const normalized = normalizeCode(raw);
  if (!normalized) return [];
  const candidates = [normalized];
  if (/^\d{12}$/.test(normalized)) {
    candidates.push(`0${normalized}`);
  } else if (/^0\d{12}$/.test(normalized)) {
    candidates.push(normalized.slice(1));
  }
  return candidates;
}

export function findProductByCode<T extends CodeMatchable>(
  products: T[],
  raw: unknown,
): T | undefined {
  const candidates = barcodeCandidates(raw);
  if (candidates.length === 0) return undefined;
  const exact = candidates[0];
  const variant = candidates[1];

  const exactBarcodeMatch = products.find(p => normalizeCode(p?.barcode) === exact);
  if (exactBarcodeMatch) return exactBarcodeMatch;

  if (variant) {
    const variantBarcodeMatch = products.find(p => normalizeCode(p?.barcode) === variant);
    if (variantBarcodeMatch) return variantBarcodeMatch;
  }

  return products.find(p => normalizeCode(p?.sku) === exact);
}
