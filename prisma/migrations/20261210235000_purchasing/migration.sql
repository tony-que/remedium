-- Purchasing: item lines of bills and vendor credits, and the purchase_lines
-- view the Purchasing tab reads. The view has the same columns as sales_lines so
-- the dashboard queries serve both tabs: the vendor is in customer_qbo_id /
-- customer_name, the bill or vendor credit in invoice_qbo_id. Only product SKUs
-- count (the owner chose SKU purchases only), so non-product items are left out.
CREATE TABLE "bill_lines" (
    "id" BIGSERIAL NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_qbo_id" TEXT NOT NULL,
    "doc_number" TEXT,
    "txn_date" DATE NOT NULL,
    "vendor_qbo_id" TEXT NOT NULL,
    "vendor_name" TEXT,
    "line_num" INTEGER NOT NULL,
    "item_qbo_id" TEXT,
    "item_name" TEXT,
    "qty" DECIMAL(12,2) NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "description" TEXT,

    CONSTRAINT "bill_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bill_lines_doc_type_doc_qbo_id_line_num_key" ON "bill_lines"("doc_type", "doc_qbo_id", "line_num");
CREATE INDEX "bill_lines_txn_date_idx" ON "bill_lines"("txn_date");
CREATE INDEX "bill_lines_vendor_qbo_id_idx" ON "bill_lines"("vendor_qbo_id");
CREATE INDEX "bill_lines_item_qbo_id_idx" ON "bill_lines"("item_qbo_id");

CREATE VIEW "purchase_lines" AS
SELECT * FROM (
SELECT
  l."id"                                             AS line_id,
  l."doc_type"                                       AS doc_type,
  l."doc_qbo_id"                                     AS invoice_qbo_id,
  l."doc_number"                                     AS doc_number,
  l."txn_date"                                       AS txn_date,
  date_trunc('month', l."txn_date")::date            AS month,
  l."vendor_qbo_id"                                  AS customer_qbo_id,
  COALESCE(l."vendor_name", '(unknown vendor)')      AS customer_name,
  l."item_qbo_id"                                    AS item_qbo_id,
  COALESCE(it."sku", f.sku, '(no item)')            AS sku,
  COALESCE(it."base_sku", f.sku, '(no item)')       AS base_sku,
  it."category"                                      AS category,
  COALESCE(it."is_product", false)                   AS is_product,
  COALESCE(it."is_pack_variant", false)              AS is_pack_variant,
  l."description"                                    AS description,
  l."unit_price"                                     AS unit_price,
  CASE WHEN l."doc_type" = 'vendor_credit' THEN -l."qty"    ELSE l."qty"    END AS qty,
  CASE WHEN l."doc_type" = 'vendor_credit' THEN -l."amount" ELSE l."amount" END AS amount,
  sc."eaches_per_unit"                               AS eaches_per_unit,
  (sc."sku" IS NOT NULL)                             AS has_conversion,
  COALESCE(
    CASE WHEN l."doc_type" = 'vendor_credit' THEN -l."qty" ELSE l."qty" END * sc."eaches_per_unit",
    0
  )::numeric(14, 2)                                  AS eaches,
  -- Product line: the same rule as sales_lines (and productLineOf in lib/items.ts).
  CASE
    WHEN NOT COALESCE(it."is_product", false) THEN NULL
    WHEN upper(COALESCE(it."sku", f.sku, '')) LIKE 'HOMECARE MATTRESS%' THEN 'support'
    WHEN upper(COALESCE(it."sku", f.sku, '')) ~ '^(REM|RH)' THEN 'wound'
    WHEN upper(COALESCE(it."sku", f.sku, '')) LIKE 'SC%' THEN 'skin'
    ELSE 'other'
  END                                                AS product_line
FROM "bill_lines" l
LEFT JOIN "items" it ON it."qbo_id" = l."item_qbo_id"
CROSS JOIN LATERAL (
  SELECT NULLIF(btrim(regexp_replace(l."item_name", '^.*:', '')), '') AS sku
) f
LEFT JOIN "sku_conversions" sc ON sc."sku" = COALESCE(it."sku", f.sku)
) v
WHERE v.is_product;
