import { requireAdmin } from "@/lib/access";
import { listAllowedUsers } from "@/lib/allowlist";
import { getQboConfig, qboConfigured } from "@/lib/qbo/config";
import { connectionStatus } from "@/lib/qbo/connection";
import { AllowList } from "./allow-list";
import { QboPanel } from "./qbo-panel";
import { SyncPanel } from "./sync-panel";
import { ConversionsPanel, ItemsPanel } from "./reference-panels";
import { FbmEmailPanel } from "./email-report-panel";
import { FBM_REPORT } from "@/lib/amazon/fbm-email";
import { emailConfigured } from "@/lib/email/send";
import { AmazonSyncPanel, InventorySyncPanel, ShipmentSyncPanel, UsagePanel } from "./inventory-panel";
import { spApiCreds } from "@/lib/amazon/spapi";
import { veeqoKey } from "@/lib/amazon/veeqo";
import { track17Key } from "@/lib/shipments/track17";
import { CarrierMappingsPanel } from "./carrier-panel";
import { HcaLocationsPanel, HcaMappingUpload, HcaUsageUpload } from "./hca-panel";
import { suggestCustomers } from "@/lib/hca/implementation";
import { productSkusWithoutConversion } from "@/lib/reference-data";
import { prisma } from "@/lib/db";

const QBO_FLASH: Record<string, { ok: boolean; message: string }> = {
  connected: { ok: true, message: "QuickBooks connected." },
  connected_new_company: {
    ok: true,
    message: "Connected to a different company than before, so the old company's synced data was cleared. Press Refresh now to load this company's history.",
  },
  denied: { ok: false, message: "The connection was cancelled in QuickBooks." },
  state_mismatch: { ok: false, message: "That connection link expired or came from another browser. Try Connect again." },
  not_configured: { ok: false, message: "QuickBooks keys aren't set on the server." },
  error: { ok: false, message: "QuickBooks didn't accept the connection. Try again; details are in the server log." },
};

/** Seconds. Refresh now and Full re-read run inside this page's server actions. */
export const maxDuration = 300;

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ qbo?: string }> }) {
  const { email } = await requireAdmin();
  const { qbo } = await searchParams;
  const configured = qboConfigured();
  const config = configured ? getQboConfig() : null;
  const [users, status, runs] = await Promise.all([
    listAllowedUsers(),
    connectionStatus(config),
    prisma.syncRun.findMany({ orderBy: { startedAt: "desc" }, take: 20 }),
  ]);
  const [items, conversions, missingConversions] = await Promise.all([
    prisma.item.findMany({ where: { itemType: { not: "Category" } }, orderBy: [{ isProduct: "desc" }, { sku: "asc" }] }),
    prisma.skuConversion.findMany({ orderBy: { sku: "asc" } }),
    productSkusWithoutConversion(),
  ]);
  const [inventoryRuns, usage, shipmentRuns, carrierMappings, amazonRuns, appUsers, fbmRecipients, fbmLastSend] = await Promise.all([
    prisma.inventorySyncRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    prisma.skuUsage.findMany({ orderBy: { sku: "asc" } }),
    prisma.shipmentSyncRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    prisma.carrierMapping.findMany({ orderBy: { match: "asc" } }),
    prisma.amazonSyncRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    prisma.allowedUser.findMany({ orderBy: { email: "asc" }, select: { email: true } }),
    prisma.emailReportRecipient.findMany({ where: { report: FBM_REPORT }, select: { email: true } }),
    prisma.emailReportSend.findFirst({ where: { report: FBM_REPORT }, orderBy: { forDate: "desc" } }),
  ]);
  const [hcaLocs, hcaLinks, hcaInfo, customerRows] = await Promise.all([
    prisma.$queryRaw<{ location: string; divisions: string[] }[]>`SELECT location, array_agg(DISTINCT division ORDER BY division) AS divisions FROM hca_usage GROUP BY location ORDER BY location`,
    prisma.hcaLocationCustomer.findMany(),
    prisma.hcaUsage.aggregate({ _count: true, _max: { uploadedAt: true, uploadedBy: true } }),
    prisma.customer.findMany({ where: { active: true }, orderBy: { displayName: "asc" }, select: { qboId: true, displayName: true } }),
  ]);
  const customerList = customerRows.map((c) => ({ id: c.qboId, name: c.displayName }));
  const customerName = new Map(customerList.map((c) => [c.id, c.name]));
  const hcaLocations = hcaLocs.map((l) => ({
    name: l.location,
    divisions: l.divisions.filter(Boolean),
    customers: hcaLinks.filter((k) => k.location === l.location).map((k) => ({ id: k.customerQboId, name: customerName.get(k.customerQboId) ?? `(customer ${k.customerQboId})` })),
    suggestions: suggestCustomers(l.location, customerList).slice(0, 15),
  }));
  const iso = (d?: Date | null) => (d ? d.toISOString() : undefined);

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-10 px-4 py-10">
      <h1 className="text-2xl font-semibold">Admin</h1>

      <section aria-labelledby="qbo-heading" className="flex flex-col gap-2">
        <h2 id="qbo-heading" className="text-lg font-semibold">
          QuickBooks
        </h2>
        <QboPanel
          configured={configured}
          appEnvironment={config?.environment ?? null}
          flash={qbo ? (QBO_FLASH[qbo] ?? null) : null}
          status={{
            connected: status.connected,
            realmId: status.realmId,
            companyName: status.companyName,
            environment: status.environment,
            environmentMismatch: status.environmentMismatch,
            connectedBy: status.connectedBy,
            connectedAt: iso(status.connectedAt),
            refreshTokenExpiresAt: iso(status.refreshTokenExpiresAt),
            lastRefreshedAt: iso(status.lastRefreshedAt) ?? null,
            lastRefreshError: status.lastRefreshError,
          }}
        />
      </section>

      <section aria-labelledby="sync-heading" className="flex flex-col gap-2">
        <h2 id="sync-heading" className="text-lg font-semibold">
          Sync
        </h2>
        <p className="text-sm opacity-70">
          Runs every night at 2 a.m. Central (3 a.m. during daylight time). Refresh now picks up changes since the last
          run; Full re-read reloads everything and drops anything deleted in QuickBooks.
        </p>
        <SyncPanel
          connected={status.connected && !status.environmentMismatch}
          runs={runs.map((r) => ({
            id: r.id.toString(),
            kind: r.kind,
            status: r.status,
            triggeredBy: r.triggeredBy,
            startedAt: r.startedAt.toISOString(),
            finishedAt: r.finishedAt?.toISOString() ?? null,
            invoicesUpserted: r.invoicesUpserted,
            invoicesDeleted: r.invoicesDeleted,
            apiRequests: r.apiRequests,
            note: r.note,
            error: r.error,
          }))}
        />
      </section>

      <section aria-labelledby="inv-heading" className="flex flex-col gap-2">
        <h2 id="inv-heading" className="text-lg font-semibold">
          Inventory
        </h2>
        <p className="text-sm opacity-70">
          Stock levels refresh from QuickBooks quantity on hand every hour. Refresh inventory now pulls them immediately.
        </p>
        <InventorySyncPanel
          configured={status.connected && !status.environmentMismatch}
          runs={inventoryRuns.map((r) => ({
            id: r.id.toString(),
            status: r.status,
            triggeredBy: r.triggeredBy,
            startedAt: r.startedAt.toISOString(),
            finishedAt: r.finishedAt?.toISOString() ?? null,
            skus: r.skus,
            note: r.note,
            error: r.error,
          }))}
        />
      </section>

      <section aria-labelledby="ship-heading" className="flex flex-col gap-2">
        <h2 id="ship-heading" className="text-lg font-semibold">
          Shipments
        </h2>
        <p className="text-sm opacity-70">
          Every hour, tracking numbers are read from the Tracking no. field of recent QuickBooks invoices and checked with 17TRACK.
          {track17Key() ? " The 17TRACK key is set." : " The 17TRACK key isn't set yet: add TRACK17_API_KEY in Vercel to get delivery dates."}
        </p>
        <ShipmentSyncPanel
          configured={status.connected && !status.environmentMismatch}
          runs={shipmentRuns.map((r) => ({
            id: r.id.toString(),
            status: r.status,
            triggeredBy: r.triggeredBy,
            startedAt: r.startedAt.toISOString(),
            finishedAt: r.finishedAt?.toISOString() ?? null,
            skus: r.shipments,
            note: r.note,
            error: r.error,
          }))}
        />
        <CarrierMappingsPanel mappings={carrierMappings.map((m) => ({ match: m.match, carrierKey: m.carrierKey, carrierName: m.carrierName }))} />
      </section>

      <section aria-labelledby="amazon-heading" className="flex flex-col gap-2">
        <h2 id="amazon-heading" className="text-lg font-semibold">
          Amazon and Veeqo
        </h2>
        <p className="text-sm opacity-70">
          Every hour, Amazon orders, fees and payouts are read from Seller Central, and shipped orders from Veeqo.
          {spApiCreds() ? " Amazon is connected." : " Amazon isn't connected: add AMAZON_SP_CLIENT_ID, AMAZON_SP_CLIENT_SECRET and AMAZON_SP_REFRESH_TOKEN in Vercel."}
          {veeqoKey() ? " Veeqo is connected." : " Veeqo isn't connected: add VEEQO_API_KEY in Vercel."}
        </p>
        <AmazonSyncPanel
          runs={amazonRuns.map((r) => ({
            id: r.id.toString(),
            status: r.status,
            triggeredBy: r.triggeredBy,
            startedAt: r.startedAt.toISOString(),
            finishedAt: r.finishedAt?.toISOString() ?? null,
            skus: 0,
            note: r.note,
            error: r.error,
          }))}
        />
        <FbmEmailPanel
          users={appUsers.map((u) => u.email)}
          recipients={fbmRecipients.map((r) => r.email)}
          emailReady={emailConfigured()}
          lastSent={
            fbmLastSend
              ? `${new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(fbmLastSend.sentAt)} (${fbmLastSend.rows} shipments to ${fbmLastSend.recipients} ${fbmLastSend.recipients === 1 ? "person" : "people"})${fbmLastSend.error ? `. Not delivered to everyone: ${fbmLastSend.error}` : ""}`
              : null
          }
        />
      </section>

      <section aria-labelledby="usage-heading" className="flex flex-col gap-2">
        <h2 id="usage-heading" className="text-lg font-semibold">
          Monthly usage
        </h2>
        <p className="text-sm opacity-70">
          Your expected usage per SKU, in cases per month. Months of supply uses the greater of this and the last 3 full
          months&apos; average sales. Upload a CSV with the columns <code>sku</code> and <code>monthly_usage</code>; it
          replaces the whole table.
        </p>
        <UsagePanel usage={usage.map((u) => ({ sku: u.sku, monthlyUnits: Number(u.monthlyUnits), updatedBy: u.updatedBy, updatedAt: u.updatedAt.toISOString() }))} />
      </section>

      <section aria-labelledby="hca-heading" className="flex flex-col gap-2">
        <h2 id="hca-heading" className="text-lg font-semibold">
          HCA locations
        </h2>
        <p className="text-sm opacity-70">
          Link each HCA location in HCA&apos;s usage file to the QuickBooks customer (or customers) that buy for it. The HCA
          Implementation tab counts those customers&apos; sales against HCA&apos;s annual usage. Suggestions are customers
          whose name contains the location&apos;s city.
        </p>
        <h3 className="mt-2 font-medium">Link from a mapping file</h3>
        <HcaMappingUpload />
        <h3 className="mt-3 font-medium">Links by location</h3>
        <HcaLocationsPanel locations={hcaLocations} customers={customerList} />
        <h3 className="mt-3 font-medium">HCA usage file</h3>
        <HcaUsageUpload
          summary={
            hcaInfo._count
              ? `${hcaInfo._count} rows loaded${hcaInfo._max.uploadedAt ? ` ${hcaInfo._max.uploadedAt.toLocaleDateString("en-US", { timeZone: "America/Chicago" })}` : ""}${hcaInfo._max.uploadedBy ? ` (${hcaInfo._max.uploadedBy})` : ""}. To update it, save HCA's new Excel file as CSV and upload it here; it replaces the whole table. Links to customers are kept.`
              : "No HCA usage loaded. Save HCA's Excel file as CSV and upload it here."
          }
        />
      </section>

      <section aria-labelledby="conv-heading" className="flex flex-col gap-2">
        <h2 id="conv-heading" className="text-lg font-semibold">
          Eaches conversions
        </h2>
        <p className="text-sm opacity-70">
          Eaches = cases × eaches per case (per pack for Amazon pack variants), by each item&apos;s own SKU (so &ldquo;REMSF99B - AMZ&rdquo; has its own row). A SKU with
          no row counts as 0 eaches.
        </p>
        <ConversionsPanel
          missing={missingConversions}
          conversions={conversions.map((c) => ({
            sku: c.sku,
            eachesPerUnit: c.eachesPerUnit,
            note: c.note,
            updatedBy: c.updatedBy,
            updatedAt: c.updatedAt.toISOString(),
          }))}
        />
      </section>

      <section aria-labelledby="items-heading" className="flex flex-col gap-2">
        <h2 id="items-heading" className="text-lg font-semibold">
          Products
        </h2>
        <p className="text-sm opacity-70">
          Only products appear in the SKU views. Profit share services, shipping, R&amp;D and discount items are left
          out automatically; change any item here, and the sync keeps your choice.
        </p>
        <ItemsPanel
          items={items.map((i) => ({
            qboId: i.qboId,
            sku: i.sku,
            category: i.category,
            itemType: i.itemType,
            active: i.active,
            isProduct: i.isProduct,
            setByAdmin: i.isProductSetByAdmin,
          }))}
        />
      </section>

      <section aria-labelledby="users-heading" className="flex flex-col gap-3">
        <h2 id="users-heading" className="text-lg font-semibold">
          Who can sign in
        </h2>
        <p className="text-sm opacity-70">
          Only these addresses can see the dashboard. Changes take effect on the person&apos;s next page load.
        </p>
        <AllowList
          me={email}
          users={users.map((u) => ({
            email: u.email,
            role: u.role,
            addedBy: u.addedBy,
            createdAt: u.createdAt.toISOString(),
          }))}
        />
      </section>
    </main>
  );
}
