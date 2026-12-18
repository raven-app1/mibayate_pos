let displayCurrency = 'Ks';

export const setDisplayCurrency = (currency?: string): void => {
  const trimmed = (currency ?? '').trim();
  displayCurrency = trimmed || 'Ks';
};

export const getDisplayCurrency = (): string => displayCurrency;

export const formatCurrency = (val?: number | null, currency?: string): string => {
  const num = typeof val === 'number' && Number.isFinite(val) ? val : 0;
  const unit = (currency ?? '').trim() || displayCurrency;
  const hasFraction = Math.abs(num - Math.trunc(num)) > 1e-9;
  const formatted = num.toLocaleString(undefined, {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  });
  return `${formatted} ${unit}`;
};

export const formatCompactCurrency = (val?: number | null, currency?: string): string => {
  const num = typeof val === 'number' && Number.isFinite(val) ? val : 0;
  const unit = (currency ?? '').trim() || displayCurrency;
  if (Math.abs(num) >= 1_000_000) {
    const formatted = (num / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}M ${unit}`;
  }
  if (Math.abs(num) >= 1_000) {
    const formatted = (num / 1_000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}K ${unit}`;
  }
  return formatCurrency(num, unit);
};

export const parseLocalDayStart = (dateStr?: string | null): Date | null => {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const d = new Date(`${trimmed}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const parseLocalDayEnd = (dateStr?: string | null): Date | null => {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const d = new Date(`${trimmed}T23:59:59.999`);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const toLocalDateKey = (value: string | Date): string => {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const toLocalMonthKey = (value: string | Date): string => {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

export const sanitizeCsvCell = (value: unknown): string => {
  const str = String(value ?? '');
  const escaped = str.replace(/"/g, '""');
  const trimmedStart = str.replace(/^\s+/, '');
  const dangerous = /^[=+\-@\t\r\n]/.test(str) || /^[=+\-@]/.test(trimmedStart);
  const safe = dangerous ? `'${escaped}` : escaped;
  return `"${safe}"`;
};

export const MOBILE_PAYMENT_METHODS = ['mobile', 'kbzpay', 'kpay', 'ayapay', 'wavepay', 'other'] as const;

export const normalizePaymentMethod = (method?: string | null): string => {
  const lower = (method ?? '').trim().toLowerCase();
  if (lower === 'kpay') return 'kbzpay';
  return lower;
};

export const isMobilePaymentMethod = (method?: string | null): boolean => {
  const normalized = normalizePaymentMethod(method);
  return (MOBILE_PAYMENT_METHODS as readonly string[]).includes(normalized);
};

export const matchesPaymentFilter = (method: string | null | undefined, filter: string): boolean => {
  if (!filter || filter === 'all') return true;
  const normalized = normalizePaymentMethod(method);
  const target = normalizePaymentMethod(filter);
  if (target === 'mobile') {
    return isMobilePaymentMethod(normalized);
  }
  return normalized === target;
};

export const matchesBranchScope = (entryBranchId: string | null | undefined, selectedBranchId: string): boolean => {
  if (!selectedBranchId || selectedBranchId === 'all') return true;
  if (!entryBranchId || !entryBranchId.trim()) return false;
  return entryBranchId === selectedBranchId;
};

export const getSaleNetRevenue = (sale: { total_amount?: number | null; tax?: number | null }): number => {
  const total = Number(sale.total_amount) || 0;
  const tax = Number(sale.tax) || 0;
  return Math.max(0, total - tax);
};

export const formatCompactNumber = (val?: number | null): string => {
  const num = typeof val === 'number' && !isNaN(val) ? val : 0;
  if (Math.abs(num) >= 1_000_000) {
    const formatted = (num / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}M`;
  }
  if (Math.abs(num) >= 1_000) {
    const formatted = (num / 1_000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}K`;
  }
  return num.toLocaleString();
};

export const formatDate = (dateStr: string): string => {
  return new Date(dateStr).toLocaleString();
};

export const formatDateShort = (dateStr: string): string => {
  return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export const formatTime = (dateStr: string): string => {
  return new Date(dateStr).toLocaleTimeString();
};

export const generateId = (): string => {
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
};

export const formatDisplayEmail = (email?: string): string => {
  if (!email) return '';
  return email.replace(/@pos\.com$/i, '');
};
