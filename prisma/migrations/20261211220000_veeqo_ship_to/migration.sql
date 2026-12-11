-- Ship-to name and full address on Veeqo shipments. Forgets where the Veeqo
-- feed had read up to, so the next sync re-reads the last 120 days and fills
-- them in for shipments already stored.
ALTER TABLE "veeqo_shipments" ADD COLUMN "ship_to_name" TEXT;
ALTER TABLE "veeqo_shipments" ADD COLUMN "ship_to_address" TEXT;
DELETE FROM "amazon_sync_state" WHERE "stream" = 'veeqo';
