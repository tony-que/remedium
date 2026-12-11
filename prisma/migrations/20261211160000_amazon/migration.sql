-- Amazon tab: Seller Central orders and financial events, Veeqo shipments.
CREATE TABLE "amazon_order_lines" (
    "id" BIGSERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "purchase_date" TIMESTAMPTZ(3) NOT NULL,
    "last_updated" TIMESTAMPTZ(3),
    "order_status" TEXT NOT NULL,
    "fulfillment" TEXT NOT NULL,
    "sales_channel" TEXT,
    "sku" TEXT NOT NULL,
    "asin" TEXT,
    "product_name" TEXT,
    "item_status" TEXT,
    "quantity" INTEGER NOT NULL,
    "item_price" DECIMAL(14,2) NOT NULL,
    "item_tax" DECIMAL(14,2) NOT NULL,
    "shipping_price" DECIMAL(14,2) NOT NULL,
    "promotion_discount" DECIMAL(14,2) NOT NULL,
    "ship_city" TEXT,
    "ship_state" TEXT,
    CONSTRAINT "amazon_order_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "amazon_order_lines_order_id_idx" ON "amazon_order_lines"("order_id");
CREATE INDEX "amazon_order_lines_purchase_date_idx" ON "amazon_order_lines"("purchase_date");
CREATE INDEX "amazon_order_lines_sku_idx" ON "amazon_order_lines"("sku");

CREATE TABLE "amazon_finance_lines" (
    "id" BIGSERIAL NOT NULL,
    "posted_date" TIMESTAMPTZ(3) NOT NULL,
    "event_type" TEXT NOT NULL,
    "order_id" TEXT,
    "sku" TEXT,
    "category" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(14,2) NOT NULL,
    CONSTRAINT "amazon_finance_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "amazon_finance_lines_posted_date_idx" ON "amazon_finance_lines"("posted_date");
CREATE INDEX "amazon_finance_lines_sku_idx" ON "amazon_finance_lines"("sku");
CREATE INDEX "amazon_finance_lines_order_id_idx" ON "amazon_finance_lines"("order_id");

CREATE TABLE "veeqo_shipments" (
    "veeqo_order_id" TEXT NOT NULL,
    "shipment_key" TEXT NOT NULL,
    "order_number" TEXT,
    "channel" TEXT,
    "order_status" TEXT,
    "shipped_at" TIMESTAMPTZ(3),
    "carrier" TEXT,
    "service" TEXT,
    "tracking_number" TEXT,
    "tracking_url" TEXT,
    "customer" TEXT,
    "ship_to" TEXT,
    "skus" TEXT,
    "units" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "veeqo_shipments_pkey" PRIMARY KEY ("veeqo_order_id","shipment_key")
);
CREATE INDEX "veeqo_shipments_shipped_at_idx" ON "veeqo_shipments"("shipped_at");
CREATE INDEX "veeqo_shipments_order_number_idx" ON "veeqo_shipments"("order_number");

CREATE TABLE "amazon_sync_state" (
    "stream" TEXT NOT NULL,
    "cursor" TIMESTAMPTZ(3) NOT NULL,
    "pending_report_id" TEXT,
    "pending_from" TIMESTAMPTZ(3),
    "pending_to" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "amazon_sync_state_pkey" PRIMARY KEY ("stream")
);

CREATE TABLE "amazon_sync_runs" (
    "id" BIGSERIAL NOT NULL,
    "status" "sync_status" NOT NULL DEFAULT 'running',
    "triggered_by" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "error" TEXT,
    CONSTRAINT "amazon_sync_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "amazon_sync_runs_started_at_idx" ON "amazon_sync_runs"("started_at");
CREATE UNIQUE INDEX "amazon_sync_runs_one_running" ON "amazon_sync_runs" ((true)) WHERE "status" = 'running';
