-- Shipments: tracking numbers from QuickBooks invoices and their 17TRACK status.
CREATE TABLE "shipments" (
    "invoice_qbo_id" TEXT NOT NULL,
    "tracking_number" TEXT NOT NULL,
    "doc_number" TEXT,
    "customer_name" TEXT,
    "txn_date" DATE NOT NULL,
    "ship_date" DATE,
    "ship_via" TEXT,
    "registered" BOOLEAN NOT NULL DEFAULT false,
    "carrier" TEXT,
    "status" TEXT,
    "sub_status" TEXT,
    "eta_from" DATE,
    "eta_to" DATE,
    "last_event" TEXT,
    "last_location" TEXT,
    "last_event_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "checked_at" TIMESTAMPTZ(3),
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("invoice_qbo_id","tracking_number")
);
CREATE INDEX "shipments_tracking_number_idx" ON "shipments"("tracking_number");
CREATE INDEX "shipments_txn_date_idx" ON "shipments"("txn_date");

CREATE TABLE "shipment_sync_runs" (
    "id" BIGSERIAL NOT NULL,
    "status" "sync_status" NOT NULL DEFAULT 'running',
    "triggered_by" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "shipments" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "error" TEXT,

    CONSTRAINT "shipment_sync_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "shipment_sync_runs_started_at_idx" ON "shipment_sync_runs"("started_at");

-- One shipments sync at a time: at most one row may be running.
CREATE UNIQUE INDEX "shipment_sync_runs_one_running" ON "shipment_sync_runs" ((true)) WHERE "status" = 'running';
