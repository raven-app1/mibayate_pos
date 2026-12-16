import { describe, expect, it } from 'vitest';
import { barcodeCandidates, findProductByCode, normalizeCode } from './barcode';

describe('barcode helpers', () => {
  it('strips control characters, trims whitespace, and uppercases', () => {
    expect(normalizeCode('  ab-12\r\n\t\u007f  ')).toBe('AB-12');
    expect(normalizeCode(888001)).toBe('888001');
    expect(normalizeCode(null)).toBe('');
    expect(normalizeCode(undefined)).toBe('');
  });

  it('generates 12 and 13 digit leading-zero variants only for numeric UPC/EAN codes', () => {
    expect(barcodeCandidates('012345678905')).toEqual(['012345678905', '0012345678905']);
    expect(barcodeCandidates('0012345678905')).toEqual(['0012345678905', '012345678905']);
    expect(barcodeCandidates('1234567890123')).toEqual(['1234567890123']);
    expect(barcodeCandidates('abc-123')).toEqual(['ABC-123']);
    expect(barcodeCandidates('   ')).toEqual([]);
  });

  it('never matches empty barcode or SKU values', () => {
    const products = [{ id: 'empty', barcode: '', sku: '' }];
    expect(findProductByCode(products, '')).toBeUndefined();
    expect(findProductByCode(products, '   \r\n')).toBeUndefined();
  });

  it('matches trimmed, mixed-case, and legacy numeric barcodes', () => {
    const products = [
      { id: 'num', barcode: 888001, sku: 'NUM-1' },
      { id: 'alpha', barcode: 'AbC_123', sku: 'ALP-1' },
    ];
    expect(findProductByCode(products, ' 888001 ')).toBe(products[0]);
    expect(findProductByCode(products, 'abc_123')).toBe(products[1]);
  });

  it('prefers exact barcode over zero-padded variant and barcode over SKU', () => {
    const products = [
      { id: 'sku-hit', barcode: '999999', sku: '012345678905' },
      { id: 'variant-hit', barcode: '0012345678905', sku: 'VAR-1' },
      { id: 'exact-hit', barcode: '012345678905', sku: 'EXA-1' },
    ];
    expect(findProductByCode(products, '012345678905')).toBe(products[2]);
    expect(findProductByCode(products.slice(0, 2), '012345678905')).toBe(products[1]);
    expect(findProductByCode([products[0]], '012345678905')).toBe(products[0]);
  });
});
