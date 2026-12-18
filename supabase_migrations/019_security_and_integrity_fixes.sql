-- ============================================================
-- Mibayate POS — Migration 019: Security and Integrity Fixes
-- Idempotent forward migration. Run preflight notices before
-- applying to production. Do not blanket shift existing
-- TIMESTAMPTZ rows by -6h30m; defaults change to now() forward.
-- ============================================================

-- ── 1. Preflight Diagnostics ─────────────────────────────────
DO $$
DECLARE
  v_null_staff_count INTEGER := 0;
  v_dup_pending_count INTEGER := 0;
  v_dup_pending_sample TEXT;
  v_tax_anomaly_count INTEGER := 0;
  v_future_ts_count INTEGER := 0;
  v_min_sale_ts TIMESTAMPTZ;
  v_max_sale_ts TIMESTAMPTZ;
BEGIN
  SELECT COUNT(*) INTO v_null_staff_count
  FROM public.profiles
  WHERE role IN ('cashier', 'manager')
    AND (branch_id IS NULL OR btrim(branch_id) = '');

  RAISE NOTICE 'Preflight: % cashier/manager profile(s) with null or empty branch_id.', v_null_staff_count;

  SELECT COUNT(*), string_agg(sale_id, ', ')
  INTO v_dup_pending_count, v_dup_pending_sample
  FROM (
    SELECT sale_id
    FROM public.sale_delete_requests
    WHERE status = 'pending' AND sale_id IS NOT NULL
    GROUP BY sale_id
    HAVING COUNT(*) > 1
    LIMIT 10
  ) dupes;

  IF v_dup_pending_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % sale(s) have duplicate pending delete requests (%). Resolve duplicates before running migration 019.', v_dup_pending_count, v_dup_pending_sample;
  END IF;

  SELECT COUNT(*) INTO v_tax_anomaly_count
  FROM (
    SELECT
      s.id,
      s.total_amount,
      COALESCE(s.discount, 0) AS discount,
      COALESCE(SUM(si.total), 0) AS items_sum
    FROM public.sales s
    LEFT JOIN public.sale_items si ON si.sale_id = s.id
    GROUP BY s.id, s.total_amount, s.discount
  ) t
  WHERE (t.items_sum - t.discount) < 0
     OR (t.total_amount - (t.items_sum - t.discount)) < -0.01;

  RAISE NOTICE 'Preflight: % legacy sale(s) with unreconcilable tax delta.', v_tax_anomaly_count;

  SELECT MIN(created_at), MAX(created_at),
         COUNT(*) FILTER (WHERE created_at > now() + interval '1 hour')
  INTO v_min_sale_ts, v_max_sale_ts, v_future_ts_count
  FROM public.sales;

  RAISE NOTICE 'Preflight: sales.created_at range [%, %], future (> +1h) rows: %. Existing timestamps are preserved.', v_min_sale_ts, v_max_sale_ts, v_future_ts_count;
END $$;

-- ── 2. Backfills and Schema Additions ────────────────────────
DO $$
DECLARE
  v_default_branch_id TEXT;
  v_default_branch_name TEXT;
BEGIN
  SELECT id, name INTO v_default_branch_id, v_default_branch_name
  FROM public.branches
  WHERE is_active = true
  ORDER BY created_at ASC, id ASC
  LIMIT 1;

  IF v_default_branch_id IS NULL THEN
    SELECT id, name INTO v_default_branch_id, v_default_branch_name
    FROM public.branches
    WHERE id = 'branch-default'
    LIMIT 1;
  END IF;

  IF v_default_branch_id IS NULL THEN
    SELECT id, name INTO v_default_branch_id, v_default_branch_name
    FROM public.branches
    ORDER BY created_at ASC, id ASC
    LIMIT 1;
  END IF;

  IF v_default_branch_id IS NOT NULL THEN
    UPDATE public.profiles
    SET branch_id = v_default_branch_id,
        branch_name = COALESCE(NULLIF(btrim(branch_name), ''), v_default_branch_name)
    WHERE role IN ('cashier', 'manager')
      AND (branch_id IS NULL OR btrim(branch_id) = '');
  ELSE
    RAISE NOTICE 'No branch exists in public.branches; skipping staff branch backfill.';
  END IF;
END $$;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS tax NUMERIC NOT NULL DEFAULT 0;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

UPDATE public.sales s
SET tax = ROUND((s.total_amount - calc.net_subtotal)::numeric, 2)
FROM (
  SELECT
    si.sale_id,
    SUM(si.total) - COALESCE(s2.discount, 0) AS net_subtotal
  FROM public.sale_items si
  JOIN public.sales s2 ON s2.id = si.sale_id
  GROUP BY si.sale_id, s2.discount
) calc
WHERE s.id = calc.sale_id
  AND s.tax = 0
  AND calc.net_subtotal >= 0
  AND (s.total_amount - calc.net_subtotal) > 0;

CREATE UNIQUE INDEX IF NOT EXISTS sales_cashier_idempotency_key_idx
  ON public.sales (cashier_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.sale_delete_requests
  ADD COLUMN IF NOT EXISTS original_sale_id TEXT;

ALTER TABLE public.sale_delete_requests
  ADD COLUMN IF NOT EXISTS items JSONB;

UPDATE public.sale_delete_requests
SET original_sale_id = sale_id
WHERE original_sale_id IS NULL
  AND sale_id IS NOT NULL;

UPDATE public.sale_delete_requests r
SET items = snap.items_json
FROM (
  SELECT
    si.sale_id,
    jsonb_agg(
      jsonb_build_object(
        'id', si.id,
        'sale_id', si.sale_id,
        'product_id', si.product_id,
        'product_name', si.product_name,
        'quantity', si.quantity,
        'unit_price', si.unit_price,
        'unit_cost', si.unit_cost,
        'total', si.total
      )
      ORDER BY si.id
    ) AS items_json
  FROM public.sale_items si
  GROUP BY si.sale_id
) snap
WHERE r.sale_id = snap.sale_id
  AND r.items IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sale_delete_requests_one_pending_per_sale_idx
  ON public.sale_delete_requests (sale_id)
  WHERE status = 'pending' AND sale_id IS NOT NULL;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('profiles', 'created_at'),
      ('branches', 'created_at'),
      ('products', 'created_at'),
      ('products', 'updated_at'),
      ('product_stock', 'updated_at'),
      ('sales', 'created_at'),
      ('sale_items', 'created_at'),
      ('inventory_transactions', 'created_at'),
      ('business_settings', 'updated_at'),
      ('cash_flow', 'created_at'),
      ('sale_delete_requests', 'requested_at'),
      ('label_templates', 'created_at'),
      ('label_templates', 'updated_at')
    ) AS t(tbl, col)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND column_name = r.col
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT now()', r.tbl, r.col);
    END IF;
  END LOOP;
END $$;

-- ── 3. Triggers and Access Helpers ───────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, name, role)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'name'), ''), split_part(NEW.email, '@', 1)),
    'cashier'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.protect_profile_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IN ('authenticated', 'anon') AND NOT public.current_user_is_owner() THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.role <> 'cashier' THEN
        RAISE EXCEPTION 'Unauthorized: Only owners can assign non-cashier roles';
      END IF;
      IF NEW.branch_id IS NOT NULL AND btrim(NEW.branch_id) <> '' AND NOT public.current_user_can_access_branch(NEW.branch_id) THEN
        RAISE EXCEPTION 'Unauthorized: Cannot assign profile to another branch';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.role IS DISTINCT FROM OLD.role THEN
        RAISE EXCEPTION 'Unauthorized: Only owners can modify user roles';
      END IF;
      IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.branch_name IS DISTINCT FROM OLD.branch_name THEN
        RAISE EXCEPTION 'Unauthorized: Only owners can modify branch assignment';
      END IF;
      IF NEW.email IS DISTINCT FROM OLD.email THEN
        RAISE EXCEPTION 'Unauthorized: Only owners can modify profile email';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_role ON public.profiles;
CREATE TRIGGER trg_protect_profile_role
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_role();

CREATE OR REPLACE FUNCTION public.current_user_can_access_branch(target_branch_id text)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_user_branch text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  SELECT role, branch_id INTO v_role, v_user_branch
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role = 'owner' THEN
    RETURN true;
  ELSIF v_role IN ('manager', 'cashier') THEN
    IF v_user_branch IS NULL OR btrim(v_user_branch) = '' OR target_branch_id IS NULL OR btrim(target_branch_id) = '' THEN
      RETURN false;
    END IF;
    RETURN v_user_branch = target_branch_id;
  ELSE
    RETURN false;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.current_user_can_access_branch(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_can_access_branch(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.current_user_can_access_branch(text) TO authenticated;

-- ── 4. Row-Level Security Lockdown ───────────────────────────
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'profiles',
        'products',
        'product_stock',
        'sales',
        'sale_items',
        'sale_delete_requests',
        'cash_flow',
        'label_templates'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read profiles"
  ON public.profiles FOR SELECT
  USING (auth.role() = 'authenticated');

CREATE POLICY "Owners can insert profiles"
  ON public.profiles FOR INSERT
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_owner()
  );

CREATE POLICY "Users or owners can update profiles"
  ON public.profiles FOR UPDATE
  USING (
    auth.role() = 'authenticated'
    AND (auth.uid() = id OR public.current_user_is_owner())
  )
  WITH CHECK (
    auth.role() = 'authenticated'
    AND (auth.uid() = id OR public.current_user_is_owner())
  );

CREATE POLICY "Owners can delete profiles"
  ON public.profiles FOR DELETE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_owner()
  );

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read products"
  ON public.products FOR SELECT
  USING (auth.role() = 'authenticated');

CREATE POLICY "Authorized users can insert products"
  ON public.products FOR INSERT
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  );

CREATE POLICY "Authorized users can update products"
  ON public.products FOR UPDATE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  )
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  );

CREATE POLICY "Owners can delete products"
  ON public.products FOR DELETE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_owner()
  );

ALTER TABLE public.product_stock ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read product_stock"
  ON public.product_stock FOR SELECT
  USING (auth.role() = 'authenticated');

CREATE POLICY "Authorized users can insert product_stock"
  ON public.product_stock FOR INSERT
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_can_manage_product(branch_id)
  );

CREATE POLICY "Authorized users can update product_stock"
  ON public.product_stock FOR UPDATE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_can_manage_product(branch_id)
  )
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_can_manage_product(branch_id)
  );

CREATE POLICY "Owners can delete product_stock"
  ON public.product_stock FOR DELETE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_owner()
  );

ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authorized users can read sales"
  ON public.sales FOR SELECT
  USING (
    auth.role() = 'authenticated'
    AND (
      cashier_id = auth.uid()
      OR public.current_user_can_access_branch(branch_id)
    )
  );

ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authorized users can read sale_items"
  ON public.sale_items FOR SELECT
  USING (
    auth.role() = 'authenticated'
    AND EXISTS (
      SELECT 1 FROM public.sales s
      WHERE s.id = sale_id
        AND (
          s.cashier_id = auth.uid()
          OR public.current_user_can_access_branch(s.branch_id)
        )
    )
  );

ALTER TABLE public.sale_delete_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authorized users can read sale_delete_requests"
  ON public.sale_delete_requests FOR SELECT
  USING (
    auth.role() = 'authenticated'
    AND (
      cashier_id = auth.uid()
      OR (
        public.current_user_is_manager_or_owner()
        AND public.current_user_can_access_branch(branch_id)
      )
    )
  );

ALTER TABLE public.cash_flow ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authorized users can read cash_flow"
  ON public.cash_flow FOR SELECT
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_can_access_branch(branch_id)
  );

CREATE POLICY "Managers and owners can insert cash_flow"
  ON public.cash_flow FOR INSERT
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
    AND public.current_user_can_access_branch(branch_id)
  );

CREATE POLICY "Managers and owners can update cash_flow"
  ON public.cash_flow FOR UPDATE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
    AND public.current_user_can_access_branch(branch_id)
  )
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
    AND public.current_user_can_access_branch(branch_id)
  );

CREATE POLICY "Managers and owners can delete cash_flow"
  ON public.cash_flow FOR DELETE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
    AND public.current_user_can_access_branch(branch_id)
  );

ALTER TABLE public.label_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read label_templates"
  ON public.label_templates FOR SELECT
  USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and owners can insert label_templates"
  ON public.label_templates FOR INSERT
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  );

CREATE POLICY "Managers and owners can update label_templates"
  ON public.label_templates FOR UPDATE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  )
  WITH CHECK (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  );

CREATE POLICY "Managers and owners can delete label_templates"
  ON public.label_templates FOR DELETE
  USING (
    auth.role() = 'authenticated'
    AND public.current_user_is_manager_or_owner()
  );

-- ── 5. Security-Definer RPCs ─────────────────────────────────
DROP FUNCTION IF EXISTS public.deduct_product_stock(text, integer);
DROP FUNCTION IF EXISTS public.deduct_product_stock(text, text, integer);

CREATE OR REPLACE FUNCTION public.checkout_sale(
  p_items jsonb,
  p_discount numeric DEFAULT 0,
  p_apply_tax boolean DEFAULT false,
  p_payment_method text DEFAULT 'cash',
  p_customer_name text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_branch_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_branch_id text;
  v_branch_name text;
  v_key text;
  v_existing_sale public.sales%ROWTYPE;
  v_existing_items jsonb;
  v_discount numeric;
  v_subtotal numeric := 0;
  v_tax_rate numeric := 0;
  v_tax numeric := 0;
  v_total_amount numeric := 0;
  v_sale_id text;
  v_sale public.sales%ROWTYPE;
  v_payment text;
  v_seen_products text[] := ARRAY[]::text[];
  v_item jsonb;
  v_product_id text;
  v_qty_num numeric;
  v_qty int;
  v_product public.products%ROWTYPE;
  v_current_stock int;
  v_line_total numeric;
  v_items_json jsonb := '[]'::jsonb;
  v_idx int := 0;
  v_now timestamptz := now();
  v_sorted RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: User profile not found';
  END IF;

  v_key := btrim(COALESCE(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Validation error: idempotency_key is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || v_key, 0));

  SELECT * INTO v_existing_sale
  FROM public.sales
  WHERE cashier_id = v_uid AND idempotency_key = v_key
  LIMIT 1;

  IF FOUND THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(si) ORDER BY si.id), '[]'::jsonb)
    INTO v_existing_items
    FROM public.sale_items si
    WHERE si.sale_id = v_existing_sale.id;

    RETURN to_jsonb(v_existing_sale) || jsonb_build_object('items', v_existing_items);
  END IF;

  IF p_branch_id IS NOT NULL AND btrim(p_branch_id) <> '' THEN
    IF v_profile.role NOT IN ('owner', 'manager') THEN
      RAISE EXCEPTION 'Unauthorized: Cashiers cannot override branch_id';
    END IF;
    IF NOT public.current_user_can_access_branch(btrim(p_branch_id)) THEN
      RAISE EXCEPTION 'Unauthorized: Branch access denied';
    END IF;
    v_branch_id := btrim(p_branch_id);
  ELSE
    v_branch_id := NULLIF(btrim(COALESCE(v_profile.branch_id, '')), '');
  END IF;

  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'Validation error: No branch assigned to this account';
  END IF;

  SELECT name INTO v_branch_name FROM public.branches WHERE id = v_branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Validation error: Branch "%" does not exist', v_branch_id;
  END IF;

  v_payment := btrim(COALESCE(p_payment_method, ''));
  IF v_payment = '' THEN
    RAISE EXCEPTION 'Validation error: payment_method is required';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Validation error: Cart cannot be empty';
  END IF;

  v_discount := COALESCE(p_discount, 0);
  IF v_discount = 'NaN'::numeric OR v_discount = 'Infinity'::numeric OR v_discount = '-Infinity'::numeric OR v_discount < 0 THEN
    RAISE EXCEPTION 'Validation error: discount must be a finite non-negative number';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := btrim(COALESCE(v_item->>'product_id', ''));
    IF v_product_id = '' THEN
      RAISE EXCEPTION 'Validation error: Each cart item requires product_id';
    END IF;

    IF v_product_id = ANY(v_seen_products) THEN
      RAISE EXCEPTION 'Validation error: Duplicate product "%" in cart', v_product_id;
    END IF;
    v_seen_products := array_append(v_seen_products, v_product_id);

    IF jsonb_typeof(v_item->'quantity') <> 'number' THEN
      RAISE EXCEPTION 'Validation error: Item quantity must be numeric';
    END IF;
    v_qty_num := (v_item->>'quantity')::numeric;
    IF v_qty_num <= 0 OR floor(v_qty_num) <> v_qty_num OR v_qty_num > 2147483647 THEN
      RAISE EXCEPTION 'Validation error: Item quantity must be a positive integer';
    END IF;
    v_qty := v_qty_num::int;

    SELECT * INTO v_product FROM public.products WHERE id = v_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Validation error: Product "%" does not exist', v_product_id;
    END IF;

    v_subtotal := v_subtotal + (COALESCE(v_product.price, 0) * v_qty);
  END LOOP;

  IF v_discount > v_subtotal THEN
    RAISE EXCEPTION 'Validation error: Discount cannot exceed subtotal';
  END IF;

  IF COALESCE(p_apply_tax, false) THEN
    SELECT LEAST(100, GREATEST(0, COALESCE(tax_rate, 0)))
    INTO v_tax_rate
    FROM public.business_settings
    WHERE id = 'main';
    v_tax_rate := COALESCE(v_tax_rate, 0);
    IF v_tax_rate > 0 AND (v_subtotal - v_discount) > 0 THEN
      v_tax := ROUND(((v_subtotal - v_discount) * v_tax_rate) / 100.0, 2);
    END IF;
  END IF;

  v_total_amount := ROUND(GREATEST(0, v_subtotal - v_discount) + v_tax, 2);
  v_sale_id := 'sale-' || gen_random_uuid()::text;

  INSERT INTO public.sales (
    id,
    cashier_id,
    cashier_name,
    branch_id,
    branch_name,
    total_amount,
    discount,
    tax,
    payment_method,
    customer_name,
    customer_phone,
    idempotency_key,
    created_at
  )
  VALUES (
    v_sale_id,
    v_uid,
    v_profile.name,
    v_branch_id,
    v_branch_name,
    v_total_amount,
    ROUND(v_discount, 2),
    v_tax,
    v_payment,
    NULLIF(btrim(COALESCE(p_customer_name, '')), ''),
    NULLIF(btrim(COALESCE(p_customer_phone, '')), ''),
    v_key,
    v_now
  )
  RETURNING * INTO v_sale;

  FOR v_sorted IN
    SELECT
      btrim(elem->>'product_id') AS product_id,
      (elem->>'quantity')::int AS quantity
    FROM jsonb_array_elements(p_items) elem
    ORDER BY btrim(elem->>'product_id')
  LOOP
    v_idx := v_idx + 1;
    SELECT * INTO v_product FROM public.products WHERE id = v_sorted.product_id;

    IF COALESCE(v_product.use_stock, true) THEN
      SELECT quantity INTO v_current_stock
      FROM public.product_stock
      WHERE product_id = v_sorted.product_id AND branch_id = v_branch_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'No stock record for product "%" at branch "%"', v_product.name, v_branch_name;
      END IF;

      IF v_current_stock < v_sorted.quantity THEN
        RAISE EXCEPTION 'Insufficient stock for "%": available %, requested %', v_product.name, v_current_stock, v_sorted.quantity;
      END IF;

      UPDATE public.product_stock
      SET quantity = quantity - v_sorted.quantity,
          updated_at = v_now
      WHERE product_id = v_sorted.product_id AND branch_id = v_branch_id;
    END IF;

    v_line_total := ROUND(COALESCE(v_product.price, 0) * v_sorted.quantity, 2);

    INSERT INTO public.sale_items (
      id,
      sale_id,
      product_id,
      product_name,
      quantity,
      unit_price,
      unit_cost,
      total,
      created_at
    )
    VALUES (
      'sitem-' || gen_random_uuid()::text || '-' || v_idx,
      v_sale_id,
      v_product.id,
      v_product.name,
      v_sorted.quantity,
      COALESCE(v_product.price, 0),
      COALESCE(v_product.cost, 0),
      v_line_total,
      v_now
    );

    INSERT INTO public.inventory_transactions (
      id,
      product_id,
      product_name,
      branch_id,
      branch_name,
      type,
      quantity,
      notes,
      performed_by,
      created_at
    )
    VALUES (
      gen_random_uuid()::text,
      v_product.id,
      v_product.name,
      v_branch_id,
      v_branch_name,
      'sale',
      v_sorted.quantity,
      'Sold at POS to ' || COALESCE(NULLIF(btrim(COALESCE(p_customer_name, '')), ''), 'Walk-in Customer'),
      v_profile.name,
      v_now
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(to_jsonb(si) ORDER BY si.id), '[]'::jsonb)
  INTO v_items_json
  FROM public.sale_items si
  WHERE si.sale_id = v_sale_id;

  RETURN to_jsonb(v_sale) || jsonb_build_object('items', v_items_json);
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_sale(jsonb, numeric, boolean, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checkout_sale(jsonb, numeric, boolean, text, text, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.checkout_sale(jsonb, numeric, boolean, text, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.restock_product_stock(
  p_product_id text,
  p_branch_id text,
  p_qty int,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_product_name text;
  v_branch_name text;
  v_new_qty int;
  v_old_qty int;
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_is_manager_or_owner() THEN
    RAISE EXCEPTION 'Unauthorized: Only managers and owners can restock products';
  END IF;

  IF NOT public.current_user_can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Unauthorized: Branch access denied';
  END IF;

  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Validation error: Restock quantity must be a positive integer';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: User profile not found';
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Validation error: Product "%" does not exist', p_product_id;
  END IF;

  SELECT name INTO v_branch_name FROM public.branches WHERE id = p_branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Validation error: Branch "%" does not exist', p_branch_id;
  END IF;

  INSERT INTO public.product_stock (id, product_id, branch_id, quantity, updated_at)
  VALUES ('pstock-' || p_product_id || '-' || p_branch_id, p_product_id, p_branch_id, p_qty, v_now)
  ON CONFLICT (product_id, branch_id)
  DO UPDATE SET
    quantity = public.product_stock.quantity + EXCLUDED.quantity,
    updated_at = v_now
  RETURNING quantity INTO v_new_qty;

  v_old_qty := v_new_qty - p_qty;

  INSERT INTO public.inventory_transactions (
    id,
    product_id,
    product_name,
    branch_id,
    branch_name,
    type,
    quantity,
    notes,
    performed_by,
    created_at
  )
  VALUES (
    gen_random_uuid()::text,
    p_product_id,
    v_product_name,
    p_branch_id,
    v_branch_name,
    'stock-in',
    p_qty,
    COALESCE(NULLIF(btrim(p_notes), ''), 'Restocked +' || p_qty || '. Old stock: ' || v_old_qty || ', New stock: ' || v_new_qty),
    v_profile.name,
    v_now
  );

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'branch_id', p_branch_id,
    'old_stock', v_old_qty,
    'new_stock', v_new_qty
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restock_product_stock(text, text, int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restock_product_stock(text, text, int, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.restock_product_stock(text, text, int, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_sale_delete_request(
  p_sale_id text,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_sale public.sales%ROWTYPE;
  v_items_json jsonb;
  v_req public.sale_delete_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale "%" not found', p_sale_id;
  END IF;

  IF NOT (
    v_sale.cashier_id = v_uid
    OR (public.current_user_is_manager_or_owner() AND public.current_user_can_access_branch(v_sale.branch_id))
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Cannot request deletion for this sale';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.sale_delete_requests
    WHERE sale_id = p_sale_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A pending delete request already exists for this sale';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', si.id,
      'sale_id', si.sale_id,
      'product_id', si.product_id,
      'product_name', si.product_name,
      'quantity', si.quantity,
      'unit_price', si.unit_price,
      'unit_cost', si.unit_cost,
      'total', si.total
    )
    ORDER BY si.id
  ), '[]'::jsonb)
  INTO v_items_json
  FROM public.sale_items si
  WHERE si.sale_id = v_sale.id;

  INSERT INTO public.sale_delete_requests (
    id,
    sale_id,
    original_sale_id,
    cashier_id,
    cashier_name,
    branch_id,
    branch_name,
    total_amount,
    reason,
    status,
    requested_at,
    items
  )
  VALUES (
    'delreq-' || gen_random_uuid()::text,
    v_sale.id,
    v_sale.id,
    v_sale.cashier_id,
    v_sale.cashier_name,
    v_sale.branch_id,
    v_sale.branch_name,
    v_sale.total_amount,
    COALESCE(btrim(p_reason), ''),
    'pending',
    now(),
    v_items_json
  )
  RETURNING * INTO v_req;

  RETURN to_jsonb(v_req);
END;
$$;

REVOKE ALL ON FUNCTION public.create_sale_delete_request(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_sale_delete_request(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_sale_delete_request(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_sale_delete_request(
  p_request_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller public.profiles%ROWTYPE;
  v_req public.sale_delete_requests%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_items_json jsonb;
  v_item RECORD;
  v_use_stock boolean;
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_caller.role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Unauthorized: Only managers and owners can approve delete requests';
  END IF;

  SELECT * INTO v_req FROM public.sale_delete_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delete request "%" not found', p_request_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Delete request "%" is already %', p_request_id, v_req.status;
  END IF;

  IF v_req.sale_id IS NULL THEN
    RAISE EXCEPTION 'Delete request "%" references a sale that no longer exists', p_request_id;
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = v_req.sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale "%" no longer exists', v_req.sale_id;
  END IF;

  IF NOT public.current_user_can_access_branch(v_sale.branch_id) THEN
    RAISE EXCEPTION 'Unauthorized: Branch access denied for this sale';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', si.id,
      'sale_id', si.sale_id,
      'product_id', si.product_id,
      'product_name', si.product_name,
      'quantity', si.quantity,
      'unit_price', si.unit_price,
      'unit_cost', si.unit_cost,
      'total', si.total
    )
    ORDER BY si.id
  ), '[]'::jsonb)
  INTO v_items_json
  FROM public.sale_items si
  WHERE si.sale_id = v_sale.id;

  FOR v_item IN
    SELECT product_id, product_name, quantity
    FROM public.sale_items
    WHERE sale_id = v_sale.id
    ORDER BY product_id NULLS LAST, id
  LOOP
    IF v_item.product_id IS NOT NULL AND v_sale.branch_id IS NOT NULL THEN
      SELECT use_stock INTO v_use_stock
      FROM public.products
      WHERE id = v_item.product_id;

      IF FOUND AND COALESCE(v_use_stock, true) THEN
        INSERT INTO public.product_stock (id, product_id, branch_id, quantity, updated_at)
        VALUES ('pstock-' || v_item.product_id || '-' || v_sale.branch_id, v_item.product_id, v_sale.branch_id, v_item.quantity, v_now)
        ON CONFLICT (product_id, branch_id)
        DO UPDATE SET
          quantity = public.product_stock.quantity + EXCLUDED.quantity,
          updated_at = v_now;

        INSERT INTO public.inventory_transactions (
          id,
          product_id,
          product_name,
          branch_id,
          branch_name,
          type,
          quantity,
          notes,
          performed_by,
          created_at
        )
        VALUES (
          gen_random_uuid()::text,
          v_item.product_id,
          v_item.product_name,
          v_sale.branch_id,
          v_sale.branch_name,
          'stock-in',
          v_item.quantity,
          'Restored from voided sale ' || v_sale.id,
          v_caller.name,
          v_now
        );
      END IF;
    END IF;
  END LOOP;

  UPDATE public.sale_delete_requests
  SET original_sale_id = v_sale.id,
      items = v_items_json,
      status = 'approved',
      reviewed_at = v_now,
      reviewed_by = v_caller.name
  WHERE id = p_request_id;

  DELETE FROM public.sales WHERE id = v_sale.id;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_sale_delete_request(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_sale_delete_request(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.approve_sale_delete_request(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_sale_delete_request(
  p_request_id text,
  p_rejection_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller public.profiles%ROWTYPE;
  v_req public.sale_delete_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_caller.role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Unauthorized: Only managers and owners can reject delete requests';
  END IF;

  SELECT * INTO v_req FROM public.sale_delete_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delete request "%" not found', p_request_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Delete request "%" is already %', p_request_id, v_req.status;
  END IF;

  IF NOT public.current_user_can_access_branch(v_req.branch_id) THEN
    RAISE EXCEPTION 'Unauthorized: Branch access denied';
  END IF;

  UPDATE public.sale_delete_requests
  SET status = 'rejected',
      reviewed_at = now(),
      reviewed_by = v_caller.name,
      rejection_reason = COALESCE(btrim(p_rejection_reason), '')
  WHERE id = p_request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reject_sale_delete_request(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_sale_delete_request(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.reject_sale_delete_request(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_branch(
  p_branch_id text,
  p_reassign_branch_id text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_count int;
  v_target public.branches%ROWTYPE;
BEGIN
  IF NOT public.current_user_is_owner() THEN
    RAISE EXCEPTION 'Unauthorized: Only owners can delete branches';
  END IF;

  PERFORM 1 FROM public.branches WHERE id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch "%" not found', p_branch_id;
  END IF;

  SELECT COUNT(*) INTO v_staff_count
  FROM public.profiles
  WHERE branch_id = p_branch_id AND role IN ('cashier', 'manager');

  IF v_staff_count > 0 THEN
    IF p_reassign_branch_id IS NULL OR btrim(p_reassign_branch_id) = '' OR btrim(p_reassign_branch_id) = p_branch_id THEN
      RAISE EXCEPTION 'Cannot delete branch with % active staff member(s). Supply p_reassign_branch_id to reassign them first.', v_staff_count;
    END IF;

    SELECT * INTO v_target FROM public.branches WHERE id = btrim(p_reassign_branch_id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reassignment branch "%" not found', p_reassign_branch_id;
    END IF;

    UPDATE public.profiles
    SET branch_id = v_target.id,
        branch_name = v_target.name
    WHERE branch_id = p_branch_id AND role IN ('cashier', 'manager');
  END IF;

  DELETE FROM public.branches WHERE id = p_branch_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_branch(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_branch(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_branch(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_user_account(target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_role text;
  v_owner_count int;
  v_auth_deleted int := 0;
  v_profile_deleted int := 0;
BEGIN
  IF NOT public.current_user_is_owner() THEN
    RAISE EXCEPTION 'Unauthorized: Only owners can delete user accounts';
  END IF;

  IF target_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Cannot delete your own owner account';
  END IF;

  SELECT role INTO v_target_role
  FROM public.profiles
  WHERE id = target_user_id
  FOR UPDATE;

  IF v_target_role = 'owner' THEN
    SELECT COUNT(*) INTO v_owner_count
    FROM public.profiles
    WHERE role = 'owner';

    IF v_owner_count <= 1 THEN
      RAISE EXCEPTION 'Cannot delete the last owner account';
    END IF;
  END IF;

  DELETE FROM auth.users WHERE id = target_user_id;
  GET DIAGNOSTICS v_auth_deleted = ROW_COUNT;

  IF v_auth_deleted = 0 THEN
    RAISE EXCEPTION 'Failed to delete auth.users row for target user';
  END IF;

  DELETE FROM public.profiles WHERE id = target_user_id;
  GET DIAGNOSTICS v_profile_deleted = ROW_COUNT;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_user_account(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_user_account(uuid) TO authenticated;
