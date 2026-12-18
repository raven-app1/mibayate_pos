import { createClient } from '@supabase/supabase-js';
import { Branch, Product, ProductStock, Sale, SaleItem, SaleWithItems, UserProfile, InventoryTransaction, UserRole, BusinessProfile, CashFlowEntry, SaleDeleteRequest, LabelTemplate, LabelConfig } from '../types';
import { notifyDataChanged } from './realtimeSync';

const supabaseUrl = (import.meta as any).env.VITE_SUPABASE_URL;
const supabaseAnonKey = (import.meta as any).env.VITE_SUPABASE_ANON_KEY || (import.meta as any).env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const isSupabaseConfigured =
  supabaseUrl &&
  supabaseAnonKey &&
  supabaseUrl !== 'https://your-project.supabase.co' &&
  supabaseAnonKey !== 'your-anon-key' &&
  supabaseAnonKey !== 'your-publishable-key';

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

const generateId = () => crypto.randomUUID();

const DEFAULT_BRANCH_NAME = 'Main Store';
const DEFAULT_BRANCH_ID = 'branch-default';

const SKU_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const SKU_LENGTH = 14;
const BARCODE_LENGTH = 6;
const BARCODE_MAX = 10 ** BARCODE_LENGTH - 1;

const randomSku = () => {
  let out = '';
  for (let i = 0; i < SKU_LENGTH; i++) {
    out += SKU_ALPHABET[Math.floor(Math.random() * SKU_ALPHABET.length)];
  }
  return out;
};

const normalizeSku = (value?: string | null) => String(value ?? '').trim().toUpperCase();
const normalizeBarcode = (value?: string | null) => String(value ?? '').trim().toUpperCase();

const PAGE_SIZE = 1000;

// ponytail: client fetchAllPages ceiling is ~10k rows per table; migrate to server-side pagination/date windows beyond that.
async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> {
  const results: T[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    results.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return results;
}

const parseCachedUser = (raw: string | null, expectedUserId?: string): UserProfile | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as UserProfile;
    if (!parsed || typeof parsed !== 'object' || !parsed.id) return null;
    if (expectedUserId && parsed.id !== expectedUserId) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const checkBarcodeExistsInDb = async (barcode: string, excludeId?: string): Promise<boolean> => {
  if (!supabase || !barcode) return false;
  let query = supabase
    .from('products')
    .select('id')
    .ilike('barcode', normalizeBarcode(barcode));
  if (excludeId) {
    query = query.neq('id', excludeId);
  }
  const { data, error } = await query.limit(1);
  if (error) throw error;
  return !!(data && data.length > 0);
};

export const checkSkuExistsInDb = async (sku: string, excludeId?: string): Promise<boolean> => {
  if (!supabase || !sku) return false;
  let query = supabase
    .from('products')
    .select('id')
    .ilike('sku', normalizeSku(sku));
  if (excludeId) {
    query = query.neq('id', excludeId);
  }
  const { data, error } = await query.limit(1);
  if (error) throw error;
  return !!(data && data.length > 0);
};

const collectProductCodes = async (excludeId?: string): Promise<{ skus: Set<string>; barcodes: Set<string> }> => {
  const skus = new Set<string>();
  const barcodes = new Set<string>();

  if (!supabase) return { skus, barcodes };

  const rows = await fetchAllPages<{ id: string; sku: string | null; barcode: string | null }>((from, to) =>
    supabase!
      .from('products')
      .select('id, sku, barcode')
      .range(from, to)
  );

  rows.forEach(row => {
    if (excludeId && row.id === excludeId) return;
    const sku = normalizeSku(row.sku);
    const barcode = normalizeBarcode(row.barcode);
    if (sku) skus.add(sku);
    if (barcode) barcodes.add(barcode);
  });

  return { skus, barcodes };
};

const normalizeExpiryDate = (value?: string | null): string | null => {
  const trimmed = (value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
};

const writeProductStockRows = async (rows: ProductStock[]): Promise<{ branch_id: string; message: string }[]> => {
  if (!supabase || rows.length === 0) return [];

  const { error } = await supabase
    .from('product_stock')
    .upsert(rows, { onConflict: 'product_id,branch_id' });
  if (!error) return [];

  const failures: { branch_id: string; message: string }[] = [];
  for (const row of rows) {
    const { error: rowError } = await supabase
      .from('product_stock')
      .upsert(row, { onConflict: 'product_id,branch_id' });
    if (rowError) failures.push({ branch_id: row.branch_id, message: rowError.message });
  }
  return failures;
};

const mapProductWithStocks = (
  product: Record<string, unknown>,
  rawStocks: ProductStock[] | undefined,
  allBranches: Branch[],
  selectedBranchId?: string
): Product => {
  const prodStocks: ProductStock[] = (Array.isArray(rawStocks) ? rawStocks : []).map(st => ({
    ...st,
    quantity: Number(st.quantity ?? 0) || 0
  }));

  let stock = 0;
  let branchId: string | undefined = undefined;

  if (selectedBranchId && selectedBranchId !== 'all') {
    const targetBranch = allBranches.find(b =>
      b.id.toLowerCase() === selectedBranchId.toLowerCase() ||
      b.code.toLowerCase() === selectedBranchId.toLowerCase() ||
      b.name.toLowerCase() === selectedBranchId.toLowerCase()
    );

    const match = prodStocks.find(s => {
      if (!s.branch_id) return false;
      const sBranch = s.branch_id.trim().toLowerCase();
      const selBranch = selectedBranchId.trim().toLowerCase();
      if (sBranch === selBranch) return true;
      if (targetBranch) {
        return sBranch === targetBranch.id.toLowerCase() ||
               sBranch === targetBranch.code.toLowerCase() ||
               sBranch === targetBranch.name.toLowerCase();
      }
      return false;
    });

    stock = match ? match.quantity : 0;
    branchId = targetBranch ? targetBranch.id : selectedBranchId;
  } else {
    stock = prodStocks.reduce((sum, s) => sum + s.quantity, 0);
  }

  return {
    ...product,
    stock,
    branch_id: branchId,
    stocks: prodStocks
  } as Product;
};

const generateUniqueBarcode = async (taken: Set<string>, excludeId?: string, skipDbCheck = false): Promise<string> => {
  let highest = 0;
  taken.forEach(code => {
    if (!/^\d+$/.test(code)) return;
    const value = parseInt(code, 10);
    if (value > highest && value <= BARCODE_MAX) highest = value;
  });

  let candidateNum = highest + 1;
  while (candidateNum <= BARCODE_MAX) {
    const candidateBarcode = String(candidateNum).padStart(BARCODE_LENGTH, '0');
    if (!taken.has(candidateBarcode)) {
      if (skipDbCheck || !(await checkBarcodeExistsInDb(candidateBarcode, excludeId))) {
        taken.add(candidateBarcode);
        return candidateBarcode;
      }
      taken.add(candidateBarcode);
    }
    candidateNum++;
  }

  let attempts = 0;
  while (attempts < 100) {
    attempts++;
    const randomCandidate = Math.floor(100000 + Math.random() * 900000).toString();
    if (!taken.has(randomCandidate)) {
      if (skipDbCheck || !(await checkBarcodeExistsInDb(randomCandidate, excludeId))) {
        taken.add(randomCandidate);
        return randomCandidate;
      }
      taken.add(randomCandidate);
    }
  }

  const fallbackBarcode = Date.now().toString().slice(-6);
  taken.add(fallbackBarcode);
  return fallbackBarcode;
};

const generateUniqueSku = async (taken: Set<string>, excludeId?: string, skipDbCheck = false): Promise<string> => {
  let attempts = 0;
  while (attempts < 100) {
    attempts++;
    const sku = randomSku();
    if (!taken.has(sku)) {
      if (skipDbCheck || !(await checkSkuExistsInDb(sku, excludeId))) {
        taken.add(sku);
        return sku;
      }
      taken.add(sku);
    }
  }

  const fallbackSku = `SKU-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
  taken.add(fallbackSku);
  return fallbackSku;
};

const CURRENT_USER_KEY = 'retail_shop_current_user';
const MOCK_BUSINESS_KEY = 'retail_shop_business_profile';
const LABEL_TEMPLATES_KEY = 'retail_shop_label_templates';

export const DEFAULT_BUSINESS_PROFILE: BusinessProfile = {
  name: 'RetailHub',
  tagline: 'Multi-branch Retail POS System',
  logo_url: '',
  phone: '+95 9 123 456 789',
  email: 'info@retailhub.com',
  address: 'Yangon, Myanmar',
  tax_rate: 5,
  receipt_footer: 'Thank you for shopping with us! Please come again.',
  currency: 'Ks'
};

export const formatEmailWithDefaultDomain = (input: string): string => {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed;
  return `${trimmed}@pos.com`;
};

export const dbService = {
  auth: {
    async login(email: string, password?: string): Promise<UserProfile> {
      const cleanEmail = formatEmailWithDefaultDomain(email);

      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase is not configured. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
      }

      if (!password) {
        throw new Error('Password is required.');
      }

      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password
      });

      if (authError) throw authError;
      if (!authData.user?.id) {
        throw new Error('Sign in succeeded but no user ID was returned.');
      }

      const { data: profile, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', authData.user.id)
        .maybeSingle();

      if (error) throw error;

      if (!profile) {
        localStorage.removeItem(CURRENT_USER_KEY);
        await supabase.auth.signOut().catch(() => {});
        throw new Error('Account profile not found. Please contact the store owner.');
      }

      localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(profile));
      return profile as UserProfile;
    },

    async getCurrentUser(): Promise<UserProfile | null> {
      const userStr = localStorage.getItem(CURRENT_USER_KEY);

      if (!isSupabaseConfigured || !supabase) {
        return null;
      }

      try {
        const { data: { session } } = await supabase.auth.getSession();

        if (session?.user?.id) {
          const { data: profile, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', session.user.id)
            .maybeSingle();
          if (!error && profile) {
            localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(profile));
            return profile as UserProfile;
          }
          const cached = parseCachedUser(userStr, session.user.id);
          if (cached) return cached;
          return null;
        }

        const { data: refreshData, error: refreshError } = await supabase.auth.refreshSession();
        if (!refreshError && refreshData.session?.user?.id) {
          const { data: profile, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', refreshData.session.user.id)
            .maybeSingle();
          if (!error && profile) {
            localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(profile));
            return profile as UserProfile;
          }
          const cached = parseCachedUser(userStr, refreshData.session.user.id);
          if (cached) return cached;
          return null;
        }

        localStorage.removeItem(CURRENT_USER_KEY);
        return null;
      } catch {
        return null;
      }
    },

    async changePassword(newPassword: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
    },

    async logout(): Promise<void> {
      localStorage.removeItem(CURRENT_USER_KEY);
      if (supabase) {
        try {
          await supabase.auth.signOut();
        } catch (err) {
          console.warn('Supabase signOut failed:', err);
        }
      }
    },

    async getCashiers(): Promise<UserProfile[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .in('role', ['cashier', 'manager']);
      if (error) throw error;
      return data || [];
    },

    async addCashier(
      email: string,
      name: string,
      password?: string,
      branch_id?: string,
      branch_name?: string,
      role: UserRole = 'cashier'
    ): Promise<UserProfile> {
      if (!supabase) throw new Error('Supabase not configured.');
      const staffPassword = password && password.trim() ? password : null;
      if (!staffPassword) {
        throw new Error('Password is required for creating a cashier account.');
      }

      const tempClient = createClient(supabaseUrl, supabaseAnonKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      });

      const normalizedEmail = formatEmailWithDefaultDomain(email);
      const { data: authData, error: authError } = await tempClient.auth.signUp({
        email: normalizedEmail,
        password: staffPassword,
        options: {
          data: { name }
        }
      });

      if (authError) throw authError;

      if (!authData.user?.id) {
        throw new Error('User creation returned no ID from Supabase Auth.');
      }

      if (Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
        throw new Error(`An account with email "${normalizedEmail}" already exists.`);
      }

      const assignedRole: UserRole = role === 'manager' ? 'manager' : 'cashier';
      const profileUpdate = {
        name,
        role: assignedRole,
        branch_id: branch_id || null,
        branch_name: branch_name || null,
      };

      const { data: updatedProfile, error: profileErr } = await supabase
        .from('profiles')
        .update(profileUpdate)
        .eq('id', authData.user.id)
        .select()
        .single();

      if (profileErr) {
        const { error: cleanupErr } = await supabase.rpc('delete_user_account', { target_user_id: authData.user.id });
        if (cleanupErr) {
          console.error('Failed to clean up auth user after profile update error:', cleanupErr);
        }
        throw profileErr;
      }

      if (!authData.session) {
        notifyDataChanged('profiles');
        throw new Error(`Account created for "${normalizedEmail}" and is awaiting email confirmation before sign-in.`);
      }

      notifyDataChanged('profiles');
      return updatedProfile as UserProfile;
    },

    async updateCashier(id: string, updates: Partial<UserProfile>): Promise<UserProfile> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { password: _password, ...profileUpdates } = updates;
      const { data, error } = await supabase
        .from('profiles')
        .update(profileUpdates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('profiles');
      return data;
    },

    async deleteCashier(id: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.rpc('delete_user_account', { target_user_id: id });
      if (error) throw error;
      notifyDataChanged('profiles');
    }
  },

  branches: {
    async getAll(): Promise<Branch[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { data, error } = await supabase
        .from('branches')
        .select('*')
        .order('name', { ascending: true });
      if (error) throw error;
      return data || [];
    },

    async create(branchData: Omit<Branch, 'id' | 'created_at'>): Promise<Branch> {
      if (!supabase) throw new Error('Supabase not configured.');
      const newBranch: Branch = {
        ...branchData,
        id: 'branch-' + generateId(),
        created_at: new Date().toISOString()
      };
      const { data, error } = await supabase
        .from('branches')
        .insert(newBranch)
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('branches');
      return data;
    },

    async update(id: string, updates: Partial<Omit<Branch, 'id' | 'created_at'>>): Promise<Branch> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { data, error } = await supabase
        .from('branches')
        .update(updates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('branches');
      return data;
    },

    async delete(id: string, reassignBranchId?: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.rpc('delete_branch', {
        p_branch_id: id,
        p_reassign_branch_id: reassignBranchId || null
      });
      if (error) throw error;
      notifyDataChanged('branches');
      notifyDataChanged('product_stock');
      notifyDataChanged('products');
    }
  },

  productStocks: {
    async getAll(): Promise<ProductStock[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      return fetchAllPages<ProductStock>((from, to) =>
        supabase!.from('product_stock').select('*').range(from, to)
      );
    },

    async getByBranch(branchId: string): Promise<ProductStock[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      return fetchAllPages<ProductStock>((from, to) =>
        supabase!.from('product_stock').select('*').eq('branch_id', branchId).range(from, to)
      );
    },

    async setStock(productId: string, branchId: string, quantity: number): Promise<ProductStock> {
      if (!supabase) throw new Error('Supabase not configured.');
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('product_stock')
        .upsert(
          {
            id: `pstock-${productId}-${branchId}`,
            product_id: productId,
            branch_id: branchId,
            quantity: Math.max(0, quantity),
            updated_at: now
          },
          { onConflict: 'product_id,branch_id' }
        )
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('product_stock');
      notifyDataChanged('products');
      return data;
    }
  },

  products: {
    async getAll(selectedBranchId?: string): Promise<Product[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      const [{ data: branchesData, error: branchErr }, fallbackProducts, fallbackStocks] = await Promise.all([
        supabase.from('branches').select('*'),
        fetchAllPages<Record<string, unknown>>((from, to) =>
          supabase!
            .from('products')
            .select('*')
            .order('created_at', { ascending: false, nullsFirst: false })
            .range(from, to)
        ),
        fetchAllPages<ProductStock>((from, to) =>
          supabase!.from('product_stock').select('*').range(from, to)
        )
      ]);
      if (branchErr) throw branchErr;

      const allBranches: Branch[] = branchesData || [];
      const stocksByProduct = new Map<string, ProductStock[]>();
      fallbackStocks.forEach(st => {
        const list = stocksByProduct.get(st.product_id) || [];
        list.push(st);
        stocksByProduct.set(st.product_id, list);
      });

      return fallbackProducts.map(p =>
        mapProductWithStocks(p, stocksByProduct.get(String(p.id)) || [], allBranches, selectedBranchId)
      );
    },

    async getById(id: string, branchId?: string): Promise<Product | null> {
      if (!supabase) throw new Error('Supabase not configured.');
      const [{ data: prod, error: prodErr }, { data: stocks, error: stockErr }] = await Promise.all([
        supabase.from('products').select('*').eq('id', id).maybeSingle(),
        supabase.from('product_stock').select('*').eq('product_id', id)
      ]);
      if (prodErr) throw prodErr;
      if (stockErr) throw stockErr;
      if (!prod) return null;

      const prodStocks: ProductStock[] = (stocks || []).map(st => ({
        ...st,
        quantity: Number(st.quantity ?? 0) || 0
      }));
      let stock = 0;
      if (branchId && branchId !== 'all') {
        const match = prodStocks.find(s => s.branch_id === branchId);
        stock = match ? match.quantity : 0;
      } else {
        stock = prodStocks.reduce((sum, s) => sum + s.quantity, 0);
      }

      return {
        ...prod,
        stock,
        branch_id: branchId,
        stocks: prodStocks
      };
    },

    async generateCodes(): Promise<{ sku: string; barcode: string }> {
      const { skus, barcodes } = await collectProductCodes();
      const sku = await generateUniqueSku(skus);
      const barcode = await generateUniqueBarcode(barcodes);
      return { sku, barcode };
    },

    async create(prod: Omit<Product, 'id' | 'created_at'>, performedBy: string): Promise<Product> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { skus, barcodes } = await collectProductCodes();
      const requestedSku = normalizeSku(prod.sku);
      const requestedBarcode = normalizeBarcode(prod.barcode);

      if (requestedSku) {
        if (await checkSkuExistsInDb(requestedSku)) {
          throw new Error(`SKU "${requestedSku}" is already used by another product.`);
        }
      }
      if (requestedBarcode) {
        if (await checkBarcodeExistsInDb(requestedBarcode)) {
          throw new Error(`Barcode "${requestedBarcode}" is already used by another product.`);
        }
      }

      const finalSku = requestedSku || (await generateUniqueSku(skus));
      const finalBarcode = requestedBarcode || (await generateUniqueBarcode(barcodes));

      const { data: allBranches } = await supabase
        .from('branches')
        .select('*')
        .order('name', { ascending: true });

      const branchesList = (allBranches && allBranches.length > 0)
        ? allBranches
        : [{ id: DEFAULT_BRANCH_ID, name: DEFAULT_BRANCH_NAME }];

      const targetBranchId = prod.branch_id || branchesList[0]?.id || DEFAULT_BRANCH_ID;
      let targetBranchName = prod.branch_name || null;
      if (!targetBranchName) {
        const found = branchesList.find(b => b.id === targetBranchId);
        if (found) targetBranchName = found.name;
      }

      const productId = generateId();
      const now = new Date().toISOString();
      const initialStockQty = Math.max(0, Number(prod.stock) || 0);

      // Insert ONE row into products (no branch_id, no stock column)
      const catalogProduct = {
        id: productId,
        name: prod.name,
        sku: finalSku,
        barcode: finalBarcode,
        price: Number(prod.price) || 0,
        cost: Number(prod.cost) || 0,
        min_stock_level: typeof prod.min_stock_level === 'number' && Number.isFinite(prod.min_stock_level)
          ? Math.max(0, prod.min_stock_level)
          : 5,
        category: prod.category || 'General',
        image: prod.image || null,
        description: prod.description || '',
        use_stock: prod.use_stock !== false,
        unit_amount: Number(prod.unit_amount) || 1,
        unit_name: prod.unit_name || 'pcs',
        price_variant: prod.price_variant || 'Standard',
        expiry_date: normalizeExpiryDate(prod.expiry_date),
        updated_at: now,
        created_at: now
      };

      const { data: insertedProduct, error: prodErr } = await supabase
        .from('products')
        .insert(catalogProduct)
        .select()
        .single();

      if (prodErr) {
        console.error('Database error in products.create:', prodErr);
        if (
          (prodErr as any).code === '23505' ||
          /duplicate key value violates unique constraint/i.test(prodErr.message || '')
        ) {
          if (/barcode/i.test(prodErr.message || '')) {
            throw new Error(`Barcode "${finalBarcode}" already exists in the database.`);
          }
          if (/sku/i.test(prodErr.message || '')) {
            throw new Error(`SKU "${finalSku}" already exists in the database.`);
          }
          throw new Error('A product with this SKU or Barcode already exists in the database.');
        }
        if (
          (prodErr as any).code === '42501' ||
          /row-level security|violates.*policy|permission denied/i.test(prodErr.message || '')
        ) {
          throw new Error('Unable to create product. Please check your permissions and try again.');
        }
        throw prodErr;
      }
      const requestedStocks = (prod.stocks || []).filter(st => st && st.branch_id);
      const requestedTotal = requestedStocks.length > 0
        ? requestedStocks.reduce((sum, st) => sum + Math.max(0, Number(st.quantity) || 0), 0)
        : initialStockQty;
      const stockBranchIds = requestedStocks.length > 0
        ? Array.from(new Set(requestedStocks.map(st => st.branch_id)))
        : (targetBranchId ? [targetBranchId] : []);

      const stockRows: ProductStock[] = branchesList
        .filter(branch => stockBranchIds.includes(branch.id))
        .map(branch => {
          const customStock = requestedStocks.find(st => st.branch_id === branch.id);
          const qty = customStock !== undefined
            ? Math.max(0, Number(customStock.quantity) || 0)
            : (branch.id === targetBranchId ? initialStockQty : 0);
          return {
            id: `pstock-${productId}-${branch.id}`,
            product_id: productId,
            branch_id: branch.id,
            quantity: qty,
            updated_at: now
          };
        });

      if (stockRows.length === 0 && requestedTotal > 0) {
        const { data: deletedRows } = await supabase
          .from('products')
          .delete()
          .eq('id', productId)
          .select('id');
        const removed = Array.isArray(deletedRows) && deletedRows.length > 0;
        const error = new Error(
          removed
            ? 'Product could not be saved because no valid branch was selected for its stock.'
            : 'Product was created, but no valid branch was found for its stock. Assign a branch and set the stock again.'
        ) as Error & { productCreated?: boolean };
        if (!removed) error.productCreated = true;
        throw error;
      }

      const stockFailures = await writeProductStockRows(stockRows);
      const fatalStockFailures = stockFailures.filter(failure => {
        const row = stockRows.find(r => r.branch_id === failure.branch_id);
        return (row?.quantity ?? 0) > 0;
      });
      if (fatalStockFailures.length > 0) {
        const { data: deletedRows } = await supabase
          .from('products')
          .delete()
          .eq('id', productId)
          .select('id');
        const removed = Array.isArray(deletedRows) && deletedRows.length > 0;
        const error = new Error(
          removed
            ? `Could not save inventory stock (${fatalStockFailures[0].message}). The product was not created.`
            : `Product was created, but its stock could not be saved (${fatalStockFailures[0].message}). Open the product and set the stock again.`
        ) as Error & { productCreated?: boolean };
        if (!removed) error.productCreated = true;
        throw error;
      }

      for (const st of stockRows) {
        if (st.quantity > 0 && prod.use_stock !== false) {
          try {
            const bName = branchesList.find(b => b.id === st.branch_id)?.name || DEFAULT_BRANCH_NAME;
            await supabase.from('inventory_transactions').insert({
              id: generateId(),
              product_id: productId,
              product_name: catalogProduct.name,
              branch_id: st.branch_id,
              branch_name: bName,
              type: 'stock-in',
              quantity: st.quantity,
              notes: 'Initial stock load on product creation',
              performed_by: performedBy,
              created_at: now
            });
          } catch (txErr) {
            console.warn('inventory_transactions insert failed (non-fatal):', txErr);
          }
        }
      }

      notifyDataChanged('products');
      notifyDataChanged('product_stock');

      try {
        const createdProduct = await dbService.products.getById(productId, prod.branch_id);
        if (createdProduct) return createdProduct;
      } catch (readErr) {
        console.warn('Could not re-read created product, returning written values:', readErr);
      }

      const totalComputedStock = stockRows.reduce((sum, s) => sum + s.quantity, 0);
      return {
        ...insertedProduct,
        stock: totalComputedStock,
        branch_id: prod.branch_id,
        branch_name: targetBranchName || undefined,
        stocks: stockRows
      };
    },

    async update(id: string, updates: Partial<Omit<Product, 'id' | 'created_at'>>, performedBy: string): Promise<Product> {
      if (!supabase) throw new Error('Supabase not configured.');

      const { data: current, error: fetchErr } = await supabase
        .from('products')
        .select('*')
        .eq('id', id)
        .single();
      if (fetchErr) throw fetchErr;

      const { data: currentStocks } = await supabase
        .from('product_stock')
        .select('*')
        .eq('product_id', id);

      if (updates.sku !== undefined || updates.barcode !== undefined) {
        const nextSku = normalizeSku(updates.sku);
        const nextBarcode = normalizeBarcode(updates.barcode);
        if (nextSku && (await checkSkuExistsInDb(nextSku, id))) {
          throw new Error(`SKU "${nextSku}" is already used by another product.`);
        }
        if (nextBarcode && (await checkBarcodeExistsInDb(nextBarcode, id))) {
          throw new Error(`Barcode "${nextBarcode}" is already used by another product.`);
        }
      }
      const rawUpdates = updates as Record<string, unknown>;
      const updateStock = rawUpdates.stock;
      const updateBranchId = rawUpdates.branch_id;
      const updateBranchName = rawUpdates.branch_name;
      const updateStocks = rawUpdates.stocks;

      const ALLOWED_PRODUCT_COLUMNS = [
        'name', 'sku', 'barcode', 'price', 'cost', 'min_stock_level',
        'category', 'image', 'description', 'use_stock', 'unit_amount',
        'unit_name', 'price_variant', 'expiry_date', 'updated_at'
      ];
      const catalogUpdates: Record<string, unknown> = {};
      for (const col of ALLOWED_PRODUCT_COLUMNS) {
        if (col in rawUpdates && rawUpdates[col] !== undefined) {
          catalogUpdates[col] = rawUpdates[col];
        }
      }

      if (updates.sku !== undefined) {
        catalogUpdates.sku = normalizeSku(updates.sku);
      }
      if (updates.barcode !== undefined) {
        catalogUpdates.barcode = normalizeBarcode(updates.barcode);
      }
      if (updates.expiry_date !== undefined) {
        catalogUpdates.expiry_date = normalizeExpiryDate(updates.expiry_date);
      }
      if (updates.min_stock_level !== undefined) {
        const parsedMin = Number(updates.min_stock_level);
        catalogUpdates.min_stock_level = Number.isFinite(parsedMin) ? Math.max(0, parsedMin) : 5;
      }
      catalogUpdates.updated_at = new Date().toISOString();

      if (Object.keys(catalogUpdates).length > 0) {
        const { error } = await supabase
          .from('products')
          .update(catalogUpdates)
          .eq('id', id);
        if (error) {
          console.error('Database error in products.update:', error);
          if (
            (error as any).code === '23505' ||
            /duplicate key value violates unique constraint/i.test(error.message || '')
          ) {
            if (/barcode/i.test(error.message || '')) {
              throw new Error('Barcode already exists in the database. Please enter a different barcode.');
            }
            if (/sku/i.test(error.message || '')) {
              throw new Error('SKU already exists in the database. Please enter a different SKU.');
            }
            throw new Error('A product with this SKU or Barcode already exists in the database.');
          }
          if (
            (error as any).code === '42501' ||
            /row-level security|violates.*policy|permission denied/i.test(error.message || '')
          ) {
            throw new Error('Unable to update product. Please check your permissions and try again.');
          }
          throw error;
        }
      }
      const now = new Date().toISOString();

      if (Array.isArray(updateStocks) && updateStocks.length > 0) {
        const stockUpsertRows: ProductStock[] = (updateStocks as ProductStock[])
          .map((st): ProductStock | null => {
            const existing = (currentStocks || []).find(s => s.branch_id === st.branch_id);
            const quantity = Math.max(0, Number(st.quantity) || 0);
            if (existing && Number(existing.quantity) === quantity) return null;
            return {
              id: existing?.id || `pstock-${id}-${st.branch_id}`,
              product_id: id,
              branch_id: st.branch_id,
              quantity,
              updated_at: now
            };
          })
          .filter((row): row is ProductStock => row !== null);

        if (stockUpsertRows.length > 0) {
          const stockFailures = await writeProductStockRows(stockUpsertRows);
          if (stockFailures.length > 0) {
            throw new Error(`Product details were saved, but stock could not be updated (${stockFailures[0].message}). Please save the stock again.`);
          }

          // Fetch branch names for inventory transactions
          const { data: branchesForTx } = await supabase.from('branches').select('id, name');
          const branchNameMap = new Map((branchesForTx || []).map(b => [b.id, b.name]));

          // Record inventory transactions for changed quantities
          const txRows = stockUpsertRows
            .map(st => {
              const oldQty = (currentStocks || []).find(s => s.branch_id === st.branch_id)?.quantity || 0;
              const diff = st.quantity - Number(oldQty);
              if (diff === 0) return null;
              return {
                id: generateId(),
                product_id: id,
                product_name: (catalogUpdates.name as string) || current.name,
                branch_id: st.branch_id,
                branch_name: branchNameMap.get(st.branch_id) || DEFAULT_BRANCH_NAME,
                type: diff > 0 ? 'stock-in' : 'stock-out',
                quantity: Math.abs(diff),
                notes: `Stock adjusted manually. Old: ${oldQty}, New: ${st.quantity}`,
                performed_by: performedBy,
                created_at: now
              };
            })
            .filter(Boolean);

          if (txRows.length > 0) {
            try {
              await supabase.from('inventory_transactions').insert(txRows);
            } catch (txErr) {
              console.warn('inventory_transactions insert failed (non-fatal):', txErr);
            }
          }
        }
      } else if (updateStock !== undefined) {
        const targetBranchId = (typeof updateBranchId === 'string' && updateBranchId) || (currentStocks && currentStocks[0]?.branch_id) || DEFAULT_BRANCH_ID;
        const currentBranchStock = (currentStocks || []).find(s => s.branch_id === targetBranchId);
        const oldQty = currentBranchStock ? Number(currentBranchStock.quantity) || 0 : 0;
        const newQty = Math.max(0, Number(updateStock) || 0);

        if (newQty !== oldQty || !currentBranchStock) {
          const { error: stockErr } = await supabase
            .from('product_stock')
            .upsert({
              id: currentBranchStock?.id || `pstock-${id}-${targetBranchId}`,
              product_id: id,
              branch_id: targetBranchId,
              quantity: newQty,
              updated_at: now
            }, { onConflict: 'product_id,branch_id' });
          if (stockErr) {
            throw new Error(`Stock could not be updated (${stockErr.message}). Please try again.`);
          }

          const diff = newQty - oldQty;
          if (diff !== 0) {
            // Look up actual branch name
            const { data: branchRow } = await supabase.from('branches').select('name').eq('id', targetBranchId).maybeSingle();
            try {
              await supabase.from('inventory_transactions').insert({
                id: generateId(),
                product_id: id,
                product_name: (catalogUpdates.name as string) || current.name,
                branch_id: targetBranchId,
                branch_name: branchRow?.name || (typeof updateBranchName === 'string' && updateBranchName) || DEFAULT_BRANCH_NAME,
                type: diff > 0 ? 'stock-in' : 'stock-out',
                quantity: Math.abs(diff),
                notes: `Stock adjusted manually. Old stock: ${oldQty}, New stock: ${newQty}`,
                performed_by: performedBy,
                created_at: now
              });
            } catch (txErr) {
              console.warn('inventory_transactions insert failed (non-fatal):', txErr);
            }
          }
        }
      }

      notifyDataChanged('products');
      notifyDataChanged('product_stock');

      const targetBranchStr = typeof updateBranchId === 'string' ? updateBranchId : undefined;
      try {
        const updatedProd = await dbService.products.getById(id, targetBranchStr);
        if (updatedProd) return updatedProd;
      } catch (readErr) {
        console.warn('Could not re-read updated product, returning input values:', readErr);
      }
      return { ...current, ...updates } as Product;
    },

    async restock(id: string, quantity: number, _performedBy: string, branchId?: string, _branchName?: string): Promise<Product> {
      if (!supabase) throw new Error('Supabase not configured.');
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new Error('Restock quantity must be a positive integer.');
      }

      const { data: allBranches, error: branchErr } = await supabase.from('branches').select('*');
      if (branchErr) throw branchErr;
      const targetBranchId = branchId || (allBranches && allBranches[0]?.id) || DEFAULT_BRANCH_ID;

      const { data: rpcRes, error: rpcErr } = await supabase.rpc('restock_product_stock', {
        p_product_id: id,
        p_branch_id: targetBranchId,
        p_qty: quantity,
        p_notes: null
      });
      if (rpcErr) {
        console.error('Database error in products.restock:', rpcErr);
        if (
          (rpcErr as any).code === '42501' ||
          /row-level security|violates.*policy|permission denied|Unauthorized/i.test(rpcErr.message || '')
        ) {
          throw new Error('Unable to update product stock. Please check your permissions and try again.');
        }
        throw rpcErr;
      }

      notifyDataChanged('products');
      notifyDataChanged('product_stock');

      const restocked = await dbService.products.getById(id, targetBranchId);
      if (restocked) return restocked;
      const newStock = Number((rpcRes as { new_stock?: number } | null)?.new_stock ?? quantity);
      const { data: current } = await supabase.from('products').select('*').eq('id', id).single();
      return { ...(current as Product), stock: newStock };
    },

    async bulkImport(importedItems: Partial<Product>[], performedBy: string, branchId?: string, branchName?: string): Promise<number> {
      if (!supabase) throw new Error('Supabase not configured.');

      const { data: allBranches } = await supabase.from('branches').select('*');
      const branchesList = (allBranches && allBranches.length > 0)
        ? allBranches
        : [{ id: DEFAULT_BRANCH_ID, name: DEFAULT_BRANCH_NAME }];

      const targetBranchId = branchId || branchesList[0]?.id || DEFAULT_BRANCH_ID;
      const targetBranchName = branchName || branchesList.find(b => b.id === targetBranchId)?.name || DEFAULT_BRANCH_NAME;

      const { skus: usedSkus, barcodes: usedBarcodes } = await collectProductCodes();
      const usedIds = new Set<string>();

      const upsertProducts: any[] = [];
      const stockRowsToInsert: ProductStock[] = [];
      const txRowsToInsert: any[] = [];
      const now = new Date().toISOString();

      for (const item of importedItems) {
        let idKey = item.id || generateId();
        while (usedIds.has(idKey)) {
          idKey = generateId();
        }

        const candidateBarcode = normalizeBarcode(item.barcode);
        let barcode = candidateBarcode;
        if (!barcode || usedBarcodes.has(barcode)) {
          barcode = await generateUniqueBarcode(usedBarcodes, undefined, true);
        }

        const candidateSku = normalizeSku(item.sku || idKey);
        let sku = candidateSku;
        if (!sku || usedSkus.has(sku)) {
          sku = await generateUniqueSku(usedSkus, undefined, true);
        }

        usedIds.add(idKey);
        usedBarcodes.add(normalizeBarcode(barcode));
        usedSkus.add(sku);

        const stockQty = typeof item.stock === 'number' && Number.isFinite(item.stock) ? Math.max(0, Math.trunc(item.stock)) : 0;
        const parsedMinStock = Number(item.min_stock_level);
        const safeMinStock = item.min_stock_level !== undefined && Number.isFinite(parsedMinStock)
          ? Math.max(0, parsedMinStock)
          : 5;

        upsertProducts.push({
          id: idKey,
          sku,
          name: item.name || 'Unnamed Product',
          barcode,
          price: typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0,
          cost: typeof item.cost === 'number' && Number.isFinite(item.cost) ? item.cost : 0,
          min_stock_level: safeMinStock,
          category: item.category || 'General',
          image: item.image || null,
          description: item.description || '',
          use_stock: item.use_stock !== undefined ? item.use_stock : true,
          unit_amount: typeof item.unit_amount === 'number' && Number.isFinite(item.unit_amount) && item.unit_amount > 0 ? item.unit_amount : 1,
          unit_name: item.unit_name || 'pcs',
          price_variant: item.price_variant || 'Standard',
          expiry_date: normalizeExpiryDate(item.expiry_date),
          updated_at: now,
          created_at: item.created_at || now,
        });

        stockRowsToInsert.push({
          id: `pstock-${idKey}-${targetBranchId}`,
          product_id: idKey,
          branch_id: targetBranchId,
          quantity: stockQty,
          updated_at: now
        });

        if (stockQty > 0) {
          txRowsToInsert.push({
            id: generateId(),
            product_id: idKey,
            product_name: item.name || 'Unnamed Product',
            branch_id: targetBranchId,
            branch_name: targetBranchName,
            type: 'stock-in',
            quantity: stockQty,
            notes: 'Initial stock from CSV import',
            performed_by: performedBy,
            created_at: now
          });
        }
      }

      const { error: prodErr } = await supabase.from('products').upsert(upsertProducts);
      if (prodErr) {
        console.error('Database error in products.bulkImport:', prodErr);
        if (
          (prodErr as any).code === '23505' ||
          /duplicate key value violates unique constraint/i.test(prodErr.message || '')
        ) {
          throw new Error('Duplicate SKU or Barcode detected during CSV import. Please resolve conflicts and retry.');
        }
        if (
          (prodErr as any).code === '42501' ||
          /row-level security|violates.*policy|permission denied/i.test(prodErr.message || '')
        ) {
          throw new Error('Unable to import products. Please check your permissions and try again.');
        }
        throw new Error(prodErr.message || 'Failed to import products to database.');
      }

      if (stockRowsToInsert.length > 0) {
        const stockFailures = await writeProductStockRows(stockRowsToInsert);
        if (stockFailures.length > 0) {
          throw new Error(`Products were imported, but stock could not be saved (${stockFailures[0].message}). Import again or set the stock manually.`);
        }
      }

      if (txRowsToInsert.length > 0) {
        try {
          await supabase.from('inventory_transactions').insert(txRowsToInsert);
        } catch (txErr) {
          console.warn('inventory_transactions bulk insert warning:', txErr);
        }
      }

      notifyDataChanged('products');
      notifyDataChanged('product_stock');
      return importedItems.length;
    },

    async delete(id: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      // product_stock has ON DELETE CASCADE, sale_items/inventory_transactions have ON DELETE SET NULL
      const { error } = await supabase.from('products').delete().eq('id', id);
      if (error) {
        console.error('Database error in products.delete:', error);
        if (
          (error as any).code === '42501' ||
          /row-level security|violates.*policy|permission denied/i.test(error.message || '')
        ) {
          throw new Error('Unable to delete product. Please check your permissions and try again.');
        }
        throw error;
      }
      notifyDataChanged('products');
      notifyDataChanged('product_stock');
    }
  },

  sales: {
    async getAllWithItems(): Promise<SaleWithItems[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      const [sales, items] = await Promise.all([
        fetchAllPages<Sale>((from, to) =>
          supabase!
            .from('sales')
            .select('*')
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllPages<SaleItem>((from, to) =>
          supabase!.from('sale_items').select('*').range(from, to)
        )
      ]);

      const itemsBySale = new Map<string, SaleItem[]>();
      items.forEach(item => {
        const list = itemsBySale.get(item.sale_id) || [];
        list.push(item);
        itemsBySale.set(item.sale_id, list);
      });

      return sales.map(sale => ({
        ...sale,
        tax: Number(sale.tax) || 0,
        items: itemsBySale.get(sale.id) || []
      }));
    },

    async checkout(
      cart: { product: Product; quantity: number }[],
      paymentMethod: Sale['payment_method'],
      discount: number,
      cashier: UserProfile,
      customer?: { name?: string; phone?: string },
      tax: number = 0,
      options?: { applyTax?: boolean; idempotencyKey?: string; branchId?: string }
    ): Promise<SaleWithItems> {
      if (!supabase) throw new Error('Supabase not configured.');
      if (cart.length === 0) throw new Error('Cannot checkout an empty shopping cart');

      const mergedItems = new Map<string, number>();
      for (const item of cart) {
        if (!item?.product?.id) throw new Error('Invalid product in cart.');
        const qty = Number(item.quantity);
        if (!Number.isInteger(qty) || qty <= 0) {
          throw new Error(`Invalid quantity for "${item.product.name}". Must be a positive integer.`);
        }
        mergedItems.set(item.product.id, (mergedItems.get(item.product.id) || 0) + qty);
      }

      const safeDiscount = Math.max(0, Number(discount) || 0);
      const idempotencyKey = (options?.idempotencyKey || generateId()).trim();
      const applyTax = options?.applyTax !== undefined ? options.applyTax : Number(tax) > 0;
      const rpcItems = Array.from(mergedItems.entries()).map(([product_id, quantity]) => ({
        product_id,
        quantity
      }));

      const { data, error } = await supabase.rpc('checkout_sale', {
        p_items: rpcItems,
        p_discount: safeDiscount,
        p_apply_tax: applyTax,
        p_payment_method: paymentMethod,
        p_customer_name: customer?.name || null,
        p_customer_phone: customer?.phone || null,
        p_idempotency_key: idempotencyKey,
        p_branch_id: options?.branchId || (cashier.role === 'owner' || cashier.role === 'manager' ? cashier.branch_id || null : null)
      });

      if (error) throw error;
      if (!data) throw new Error('Checkout RPC returned no sale record.');

      notifyDataChanged('sales');
      notifyDataChanged('product_stock');
      notifyDataChanged('products');
      return data as SaleWithItems;
    }
  },

  cashFlow: {
    async getAll(): Promise<CashFlowEntry[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      return fetchAllPages<CashFlowEntry>((from, to) =>
        supabase!
          .from('cash_flow')
          .select('*')
          .order('created_at', { ascending: false })
          .range(from, to)
      );
    },

    async create(entry: Omit<CashFlowEntry, 'id' | 'created_at'>, performedBy: string): Promise<CashFlowEntry> {
      if (!supabase) throw new Error('Supabase not configured.');
      const newEntry: CashFlowEntry = {
        ...entry,
        amount: Number(Number(entry.amount).toFixed(2)),
        performed_by: performedBy,
        id: 'cf-' + generateId(),
        created_at: new Date().toISOString()
      };
      const { data, error } = await supabase
        .from('cash_flow')
        .insert(newEntry)
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('cash_flow');
      return data;
    },

    async update(id: string, updates: Partial<Omit<CashFlowEntry, 'id' | 'created_at'>>): Promise<CashFlowEntry> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { data, error } = await supabase
        .from('cash_flow')
        .update(updates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      notifyDataChanged('cash_flow');
      return data;
    },

    async delete(id: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.from('cash_flow').delete().eq('id', id);
      if (error) throw error;
      notifyDataChanged('cash_flow');
    }
  },

  transactions: {
    async getAll(): Promise<InventoryTransaction[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      return fetchAllPages<InventoryTransaction>((from, to) =>
        supabase!
          .from('inventory_transactions')
          .select('*')
          .order('created_at', { ascending: false })
          .range(from, to)
      );
    }
  },

  business: {
    async get(): Promise<BusinessProfile> {
      if (supabase) {
        try {
          const { data } = await supabase
            .from('business_settings')
            .select('*')
            .limit(1)
            .maybeSingle();
          if (data) return { ...DEFAULT_BUSINESS_PROFILE, ...data };
        } catch (err) {
          console.warn('business.get failed, using local cache:', err);
        }
      }
      const stored = localStorage.getItem(MOCK_BUSINESS_KEY);
      if (stored) {
        try {
          return { ...DEFAULT_BUSINESS_PROFILE, ...JSON.parse(stored) };
        } catch {
          return DEFAULT_BUSINESS_PROFILE;
        }
      }
      return DEFAULT_BUSINESS_PROFILE;
    },

    async update(data: Partial<BusinessProfile>): Promise<BusinessProfile> {
      const current = await this.get();
      const updated: BusinessProfile = {
        ...current,
        ...data,
        updated_at: new Date().toISOString()
      };

      if (supabase) {
        const { error } = await supabase.from('business_settings').upsert({ id: 'main', ...updated });
        if (error) throw error;
      }

      localStorage.setItem(MOCK_BUSINESS_KEY, JSON.stringify(updated));
      notifyDataChanged('business_settings');
      return updated;
    }
  },

  saleDeleteRequests: {
    async getAll(): Promise<SaleDeleteRequest[]> {
      if (!supabase) throw new Error('Supabase not configured.');
      return fetchAllPages<SaleDeleteRequest>((from, to) =>
        supabase!
          .from('sale_delete_requests')
          .select('*')
          .order('requested_at', { ascending: false })
          .range(from, to)
      );
    },

    async create(requestData: { sale_id: string; reason?: string }): Promise<SaleDeleteRequest> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { data, error } = await supabase.rpc('create_sale_delete_request', {
        p_sale_id: requestData.sale_id,
        p_reason: requestData.reason || ''
      });
      if (error) throw error;
      notifyDataChanged('sale_delete_requests');
      return data as SaleDeleteRequest;
    },

    async approve(requestId: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.rpc('approve_sale_delete_request', {
        p_request_id: requestId
      });
      if (error) throw error;
      notifyDataChanged('sale_delete_requests');
      notifyDataChanged('sales');
      notifyDataChanged('product_stock');
      notifyDataChanged('products');
    },

    async reject(requestId: string, rejectionReason?: string): Promise<void> {
      if (!supabase) throw new Error('Supabase not configured.');
      const { error } = await supabase.rpc('reject_sale_delete_request', {
        p_request_id: requestId,
        p_rejection_reason: rejectionReason || ''
      });
      if (error) throw error;
      notifyDataChanged('sale_delete_requests');
    }
  },

  labelTemplates: {
    async getAll(): Promise<LabelTemplate[]> {
      if (supabase) {
        const { data, error } = await supabase
          .from('label_templates')
          .select('*')
          .order('is_default', { ascending: false })
          .order('created_at', { ascending: true });
        if (error) throw error;
        const rows = data || [];
        localStorage.setItem(LABEL_TEMPLATES_KEY, JSON.stringify(rows));
        return rows;
      }
      const raw = localStorage.getItem(LABEL_TEMPLATES_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        } catch {}
      }
      const initial = [
        {
          id: 'default_40x20',
          name: 'Standard Product Sticker (40 × 20 mm)',
          description: '40×20mm label on 72mm roll at 203 DPI with Store Name and Product Title',
          is_default: true,
          config: {
            paperMode: 'sticker' as const,
            paperWidth: '72',
            labelWidth: '40',
            labelHeight: '20',
            barcodeWidth: '40',
            barcodeHeight: '10',
            barcodeType: 'CODE128' as const,
            cutMode: 'off' as const,
            labelGap: '1',
            feedOffset: '0',
            labelAlign: 'left' as const,
            labelOffsetX: '0',
            showStoreName: true,
            showProductName: true,
            showPrice: false,
            showCodeText: true,
            storeName: 'Mibayate',
            customLayout: true,
            layoutXY: {
              store: { x: '0', y: '1' },
              product: { x: '0', y: '3.5' },
              barcode: { x: '0', y: '8', w: '40', h: '10' },
              price: { x: '0', y: '16' },
            },
            fontSize: {
              store: 12,
              product: 10,
              price: 13,
            },
            dpi: 203 as const,
          },
          created_at: new Date().toISOString(),
        }
      ];
      localStorage.setItem(LABEL_TEMPLATES_KEY, JSON.stringify(initial));
      return initial;
    },

    async save(name: string, config: LabelConfig, options: { id?: string; description?: string; is_default?: boolean } = {}): Promise<LabelTemplate> {
      const now = new Date().toISOString();
      const id = options.id || `tmpl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const template: LabelTemplate = {
        id,
        name: name.trim() || 'Custom Label Template',
        description: options.description || '',
        is_default: !!options.is_default,
        config,
        created_at: now,
        updated_at: now,
      };

      const templates = await this.getAll();
      const existingIdx = templates.findIndex(t => t.id === id);
      let updatedList: LabelTemplate[];

      if (template.is_default) {
        templates.forEach(t => { t.is_default = false; });
      }

      if (existingIdx >= 0) {
        template.created_at = templates[existingIdx].created_at;
        templates[existingIdx] = template;
        updatedList = [...templates];
      } else {
        updatedList = [...templates, template];
      }

      if (supabase) {
        if (template.is_default) {
          const { error: resetErr } = await supabase.from('label_templates').update({ is_default: false }).neq('id', id);
          if (resetErr) throw resetErr;
        }
        const { error: upsertErr } = await supabase.from('label_templates').upsert({
          id: template.id,
          name: template.name,
          description: template.description,
          is_default: template.is_default,
          config: template.config,
          created_at: template.created_at,
          updated_at: template.updated_at,
        });
        if (upsertErr) throw upsertErr;
      }

      localStorage.setItem(LABEL_TEMPLATES_KEY, JSON.stringify(updatedList));
      notifyDataChanged('label_templates');
      return template;
    },

    async delete(id: string): Promise<void> {
      const templates = await this.getAll();
      const updatedList = templates.filter(t => t.id !== id);

      if (supabase) {
        const { error } = await supabase.from('label_templates').delete().eq('id', id);
        if (error) throw error;
      }

      localStorage.setItem(LABEL_TEMPLATES_KEY, JSON.stringify(updatedList));
      notifyDataChanged('label_templates');
    },

    async setDefault(id: string): Promise<void> {
      const templates = await this.getAll();
      templates.forEach(t => {
        t.is_default = t.id === id;
      });

      if (supabase) {
        const { error: clearErr } = await supabase.from('label_templates').update({ is_default: false }).neq('id', id);
        if (clearErr) throw clearErr;
        const { error: setErr } = await supabase.from('label_templates').update({ is_default: true }).eq('id', id);
        if (setErr) throw setErr;
      }

      localStorage.setItem(LABEL_TEMPLATES_KEY, JSON.stringify(templates));
      notifyDataChanged('label_templates');
    }
  },

  sync: {
    async syncOfflineData(): Promise<{ syncedCount: number; success: boolean; message: string }> {
      return { syncedCount: 0, success: true, message: 'App is running in online-only mode.' };
    }
  }
};