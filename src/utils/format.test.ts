import { describe, expect, it, beforeEach } from 'vitest';
import {
  formatCurrency,
  formatCompactCurrency,
  setDisplayCurrency,
  getDisplayCurrency,
  getSaleNetRevenue,
  parseLocalDayStart,
  parseLocalDayEnd,
  toLocalDateKey,
  toLocalMonthKey,
  sanitizeCsvCell,
  matchesPaymentFilter,
  matchesBranchScope,
  isMobilePaymentMethod,
} from './format';

describe('format utilities', () => {
  beforeEach(() => {
    setDisplayCurrency('Ks');
  });

  it('updates both currency formatters via setDisplayCurrency with Ks fallback', () => {
    expect(formatCurrency(1500)).toBe('1,500 Ks');
    expect(formatCompactCurrency(2500)).toBe('2.5K Ks');

    setDisplayCurrency('MMK');
    expect(formatCurrency(1500)).toBe('1,500 MMK');
    expect(formatCompactCurrency(2_000_000)).toBe('2M MMK');

    setDisplayCurrency('   ');
    expect(getDisplayCurrency()).toBe('Ks');
    expect(formatCurrency(500, 'USD')).toBe('500 USD');
  });

  it('preserves fractional decimals for tax-bearing totals', () => {
    expect(formatCurrency(1050.25)).toBe('1,050.25 Ks');
    expect(formatCurrency(1050)).toBe('1,050 Ks');
  });

  it('computes net revenue excluding persisted tax', () => {
    expect(getSaleNetRevenue({ total_amount: 1050, tax: 50 })).toBe(1000);
    expect(getSaleNetRevenue({ total_amount: 1000, tax: 0 })).toBe(1000);
    expect(getSaleNetRevenue({ total_amount: 10, tax: 50 })).toBe(0);
  });

  it('builds local day bounds and date keys', () => {
    const start = parseLocalDayStart('2026-12-01');
    const end = parseLocalDayEnd('2026-12-01');
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    expect(start!.getHours()).toBe(0);
    expect(end!.getHours()).toBe(23);
    expect(end!.getMilliseconds()).toBe(999);
    expect(toLocalDateKey(start!)).toBe('2026-12-01');
    expect(toLocalMonthKey(start!)).toBe('2026-12');
    expect(parseLocalDayStart('invalid')).toBeNull();
  });

  it('neutralizes CSV formula injection triggers including whitespace and newlines', () => {
    expect(sanitizeCsvCell('=1+1')).toBe('"\'=1+1"');
    expect(sanitizeCsvCell('+cmd')).toBe('"\'+cmd"');
    expect(sanitizeCsvCell('-100')).toBe('"\'-100"');
    expect(sanitizeCsvCell('@sum')).toBe('"\'@sum"');
    expect(sanitizeCsvCell('\tfoo')).toBe('"\'\tfoo"');
    expect(sanitizeCsvCell('\nfoo')).toBe('"\'\nfoo"');
    expect(sanitizeCsvCell('\rfoo')).toBe('"\'\rfoo"');
    expect(sanitizeCsvCell('  =1+1')).toBe('"\'  =1+1"');
    expect(sanitizeCsvCell('Normal "Item"')).toBe('"Normal ""Item"""');
  });

  it('normalizes payment methods and filters mobile wallets consistently', () => {
    expect(isMobilePaymentMethod('kbzpay')).toBe(true);
    expect(isMobilePaymentMethod('kpay')).toBe(true);
    expect(isMobilePaymentMethod('ayapay')).toBe(true);
    expect(isMobilePaymentMethod('wavepay')).toBe(true);
    expect(isMobilePaymentMethod('other')).toBe(true);
    expect(isMobilePaymentMethod('cash')).toBe(false);

    expect(matchesPaymentFilter('kbzpay', 'mobile')).toBe(true);
    expect(matchesPaymentFilter('ayapay', 'mobile')).toBe(true);
    expect(matchesPaymentFilter('kbzpay', 'kpay')).toBe(true);
    expect(matchesPaymentFilter('kpay', 'kbzpay')).toBe(true);
    expect(matchesPaymentFilter('cash', 'mobile')).toBe(false);
  });

  it('scopes null-branch rows only under all-branches view', () => {
    expect(matchesBranchScope(null, 'all')).toBe(true);
    expect(matchesBranchScope(undefined, 'all')).toBe(true);
    expect(matchesBranchScope(null, 'branch-1')).toBe(false);
    expect(matchesBranchScope('', 'branch-1')).toBe(false);
    expect(matchesBranchScope('branch-1', 'branch-1')).toBe(true);
    expect(matchesBranchScope('branch-2', 'branch-1')).toBe(false);
  });
});
