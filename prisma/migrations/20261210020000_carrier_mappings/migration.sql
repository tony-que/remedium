-- Ship via → 17TRACK carrier, for freight PRO numbers 17TRACK can't recognize.
ALTER TABLE "shipments" ADD COLUMN "carrier_key" INTEGER;
ALTER TABLE "shipments" ADD COLUMN "tried_carrier_key" INTEGER;

CREATE TABLE "carrier_mappings" (
    "match" TEXT NOT NULL,
    "carrier_key" INTEGER NOT NULL,
    "carrier_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_mappings_pkey" PRIMARY KEY ("match")
);

INSERT INTO "carrier_mappings" ("match", "carrier_key", "carrier_name") VALUES
    ('aaa cooper', 100343, 'AAA Cooper Transportation');
