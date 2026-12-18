import { describe, expect, it } from 'vitest';
import { parseProductCsv, unwrapExcelTextLiteral } from './CsvImportModal';

describe('CsvImportModal parser', () => {
  it('unwraps exact Excel text literals including doubled quotes without stripping arbitrary formulas', () => {
    expect(unwrapExcelTextLiteral('="6971604616598"')).toBe('6971604616598');
    expect(unwrapExcelTextLiteral('="""000342"""')).toBe('000342');
    expect(unwrapExcelTextLiteral('="""a""b"""')).toBe('a"b');
    expect(unwrapExcelTextLiteral('000123')).toBe('000123');
    expect(unwrapExcelTextLiteral('=SUM(A1:A2)')).toBe('=SUM(A1:A2)');
  });

  it('parses BOM, apostrophes, quoted newlines, and wrapped barcodes cleanly', () => {
    const csv = [
      '\uFEFFID,Name,Description,Category,Use Stock,Purchased Price,Unit Amount,Unit Price,Unit Name,Stock,Barcode',
      '="""00001""",Men\'s Gel,"Line 1\nLine 2",L\'Oreal,true,1000,1,2000,pcs,5,="6971604616598"',
      'sku-2,Simple Item,Note,General,false,500,1,1500,pcs,0,="""a""b"""',
    ].join('\n');

    const items = parseProductCsv(csv);
    expect(items).toHaveLength(2);
    expect(items[0].id).toBe('00001');
    expect(items[0].name).toBe("Men's Gel");
    expect(items[0].description).toBe('Line 1\nLine 2');
    expect(items[0].category).toBe("L'Oreal");
    expect(items[0].barcode).toBe('6971604616598');
    expect(items[1].barcode).toBe('a"b');
    expect(items[1].use_stock).toBe(false);
  });

  it('rejects negative prices and fractional or malformed stock with row numbers', () => {
    const header = 'ID,Name,Purchased Price,Unit Amount,Unit Price,Stock';
    expect(() => parseProductCsv(`${header}\n1,Bad Cost,-10,1,100,5`)).toThrow(/Row 2/);
    expect(() => parseProductCsv(`${header}\n2,Bad Stock,10,1,100,10.5`)).toThrow(/Row 2.*whole integer/i);
    expect(() => parseProductCsv(`${header}\n3,Bad Stock Text,10,1,100,abc`)).toThrow(/Row 2/);
  });
});
