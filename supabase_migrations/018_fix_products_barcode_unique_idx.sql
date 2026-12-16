BEGIN;

DO $$
DECLARE
  v_dup_count INTEGER;
  v_sample TEXT;
BEGIN
  SELECT COUNT(*), string_agg(norm_barcode, ', ')
  INTO v_dup_count, v_sample
  FROM (
    SELECT upper(trim(barcode)) AS norm_barcode
    FROM public.products
    WHERE barcode IS NOT NULL AND trim(barcode) <> ''
    GROUP BY upper(trim(barcode))
    HAVING COUNT(*) > 1
    LIMIT 10
  ) dupes;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Duplicate normalized barcodes found (% sample(s)): %. Resolve duplicates before creating products_barcode_unique_idx.', v_dup_count, v_sample;
  END IF;
END $$;

DROP INDEX IF EXISTS public.products_barcode_unique_idx;

CREATE UNIQUE INDEX products_barcode_unique_idx
  ON public.products (upper(trim(barcode)))
  WHERE barcode IS NOT NULL AND trim(barcode) <> '';

COMMIT;
