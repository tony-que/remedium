"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/access";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AllowListError, addAllowedUser, removeAllowedUser, setRole } from "@/lib/allowlist";

// Server actions for the admin page. Each one re-checks the caller is an
// admin: actions can be posted directly, so the layout's check isn't enough.
// Next.js rejects server-action posts from other origins, which is the CSRF
// protection for these.

export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

function parseRole(v: FormDataEntryValue | null): "admin" | "viewer" {
  if (v === "admin" || v === "viewer") return v;
  throw new AllowListError("Choose a role.");
}

async function run(fn: () => Promise<string>): Promise<ActionResult> {
  try {
    const message = await fn();
    revalidatePath("/admin");
    return { ok: true, message };
  } catch (err) {
    if (err instanceof AllowListError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function addUserAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    const role = parseRole(fd.get("role"));
    await addAllowedUser(actor, email, role);
    return `Added ${email.trim().toLowerCase()} as ${role}.`;
  });
}

export async function setRoleAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    const role = parseRole(fd.get("role"));
    await setRole(actor, email, role);
    return `${email} is now ${role}.`;
  });
}

export async function removeUserAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    await removeAllowedUser(actor, email);
    return `Removed ${email}.`;
  });
}

// ---------------------------------------------------------------------------
// QuickBooks connection
// ---------------------------------------------------------------------------

export async function testQboAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { testConnection, QboNotConnectedError } = await import("@/lib/qbo/connection");
  const { QboOAuthError } = await import("@/lib/qbo/oauth");
  const { QboConfigError } = await import("@/lib/qbo/config");
  try {
    const name = await testConnection(actor);
    revalidatePath("/admin");
    return { ok: true, message: `Connected: token refreshed and ${name ?? "the company"} answered.` };
  } catch (err) {
    revalidatePath("/admin");
    if (err instanceof QboNotConnectedError || err instanceof QboConfigError) return { ok: false, message: err.message };
    if (err instanceof QboOAuthError) {
      const hint = err.code === "invalid_grant" ? " The connection has expired or was revoked: reconnect QuickBooks." : "";
      return { ok: false, message: `${err.message}.${hint}` };
    }
    throw err;
  }
}

export async function disconnectQboAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { disconnect } = await import("@/lib/qbo/connection");
  const { revoked } = await disconnect(actor);
  revalidatePath("/admin");
  return {
    ok: true,
    message: revoked
      ? "Disconnected. QuickBooks access was revoked."
      : "Disconnected here, but Intuit couldn't be reached to revoke access. Remove the app in QuickBooks under Settings → Apps if it still shows.",
  };
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export async function syncNowAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { runSync } = await import("@/lib/sync/run");
  const mode = fd.get("mode") === "full" ? "full" : "auto";
  const r = await runSync({ trigger: actor, mode });
  revalidatePath("/admin");
  revalidatePath("/");
  if (r.status === "busy") {
    return { ok: false, message: `A sync is already running (started ${r.runningSince.toLocaleTimeString("en-US", { timeZone: "America/Chicago" })} CT).` };
  }
  if (r.status === "failed") return { ok: false, message: `Sync failed: ${r.error}` };
  const c = r.counts;
  return {
    ok: true,
    message: `Sync done (${r.kind}): ${c.invoicesUpserted} invoices and credit memos updated, ${c.invoicesDeleted} marked deleted, ${c.itemsUpserted} items, ${c.customersUpserted} customers.`,
  };
}

// ---------------------------------------------------------------------------
// Reference data: product flags and eaches conversions
// ---------------------------------------------------------------------------

async function runRef(fn: () => Promise<string>): Promise<ActionResult> {
  const { ReferenceDataError } = await import("@/lib/reference-data");
  try {
    const message = await fn();
    revalidatePath("/admin");
    revalidatePath("/");
    return { ok: true, message };
  } catch (err) {
    if (err instanceof ReferenceDataError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function setItemProductAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { setItemProduct } = await import("@/lib/reference-data");
  return runRef(async () => {
    const v = fd.get("value");
    const value = v === "true" ? true : v === "false" ? false : null;
    const r = await setItemProduct(actor, String(fd.get("qboId") ?? ""), value);
    return `${r.sku} ${r.isProduct ? "counts as a product" : "is left out of SKU views"}${value === null ? " (automatic rule)" : ""}.`;
  });
}

export async function setConversionAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { setConversion } = await import("@/lib/reference-data");
  return runRef(async () => {
    const r = await setConversion(actor, String(fd.get("sku") ?? ""), fd.get("eachesPerUnit"));
    return r.previous === null ? `Added ${r.sku}: ${r.eachesPerUnit} eaches per case.` : `${r.sku}: ${r.previous} → ${r.eachesPerUnit} eaches per case.`;
  });
}

export async function deleteConversionAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { deleteConversion } = await import("@/lib/reference-data");
  return runRef(async () => {
    const sku = String(fd.get("sku") ?? "");
    await deleteConversion(actor, sku);
    return `Removed the conversion for ${sku}. It now counts as 0 eaches.`;
  });
}

// ---------------------------------------------------------------------------
// Inventory: QuickBooks stock sync and monthly usage
// ---------------------------------------------------------------------------

export async function syncInventoryAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { runInventorySync } = await import("@/lib/inventory/sync");
  const r = await runInventorySync({ trigger: actor });
  revalidatePath("/admin");
  revalidatePath("/inventory");
  if (r.status === "busy") return { ok: false, message: "An inventory sync is already running." };
  if (r.status === "failed") return { ok: false, message: `Inventory sync failed: ${r.error}` };
  return { ok: true, message: `Inventory updated: ${r.skus} stock-tracked SKUs from QuickBooks${r.note ? ` (${r.note})` : ""}.` };
}

export async function syncShipmentsAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { runShipmentSync } = await import("@/lib/shipments/sync");
  const r = await runShipmentSync({ trigger: actor });
  revalidatePath("/admin");
  revalidatePath("/shipments");
  if (r.status === "busy") return { ok: false, message: "A shipments sync is already running." };
  if (r.status === "failed") return { ok: false, message: `Shipments sync failed: ${r.error}` };
  return { ok: true, message: `Shipments updated: ${r.shipments} tracking numbers${r.note ? ` (${r.note})` : ""}.` };
}

export async function syncAmazonAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { runAmazonSync } = await import("@/lib/amazon/sync");
  // Leave room in the request for the page to come back.
  const r = await runAmazonSync({ trigger: actor, budgetMs: 200_000 });
  revalidatePath("/admin");
  revalidatePath("/amazon");
  if (r.status === "busy") return { ok: false, message: "An Amazon sync is already running." };
  if (r.status === "failed") return { ok: false, message: `Amazon sync had a problem: ${r.error}${r.note ? ` (${r.note})` : ""}` };
  return { ok: true, message: `Amazon updated: ${r.note ?? "done"}.` };
}

/** Who gets the daily Remedium FBM shipments email: the ticked users. */
export async function setFbmRecipientsAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { FBM_REPORT } = await import("@/lib/amazon/fbm-email");
  const picked = [...new Set(form.getAll("email").map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
  const users = new Set((await prisma.allowedUser.findMany({ select: { email: true } })).map((u) => u.email));
  const emails = picked.filter((e) => users.has(e));
  await prisma.$transaction([
    prisma.emailReportRecipient.deleteMany({ where: { report: FBM_REPORT } }),
    prisma.emailReportRecipient.createMany({ data: emails.map((email) => ({ report: FBM_REPORT, email })) }),
  ]);
  await audit(actor, "report_recipients_changed", { report: FBM_REPORT, recipients: emails });
  revalidatePath("/admin");
  return { ok: true, message: emails.length ? `Saved: ${emails.length} ${emails.length === 1 ? "person gets" : "people get"} the email.` : "Saved: nobody gets the email." };
}

/** Sends yesterday's Remedium FBM email to the admin pressing the button. */
export async function sendFbmTestAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { sendFbmEmail } = await import("@/lib/amazon/fbm-email");
  const { todayCentral } = await import("@/lib/metrics/filters");
  try {
    const r = await sendFbmEmail({ today: todayCentral(), to: actor, actor });
    return r.status === "sent" ? { ok: true, message: `Sent to ${actor} (${r.rows} shipment${r.rows === 1 ? "" : "s"}).` } : { ok: false, message: `Not sent: ${r.reason}.` };
  } catch (e) {
    return { ok: false, message: `Not sent: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Add or replace a Ship via → 17TRACK carrier mapping (op=delete removes one). */
export async function carrierMappingAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  await requireAdmin();
  const match = String(form.get("match") ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!match) return { ok: false, message: "Enter the Ship via text to match." };
  if (form.get("op") === "delete") {
    await prisma.carrierMapping.deleteMany({ where: { match } });
    revalidatePath("/admin");
    return { ok: true, message: `Removed "${match}".` };
  }
  const key = Number(String(form.get("carrierKey") ?? "").trim());
  if (!Number.isInteger(key) || key <= 0) return { ok: false, message: "The 17TRACK carrier ID is a number, e.g. 100343." };
  const name = String(form.get("carrierName") ?? "").trim() || null;
  await prisma.carrierMapping.upsert({ where: { match }, create: { match, carrierKey: key, carrierName: name }, update: { carrierKey: key, carrierName: name } });
  revalidatePath("/admin");
  return { ok: true, message: `Ship via containing "${match}" now goes to 17TRACK carrier ${key}. It applies at the next shipments refresh.` };
}

/** Max upload size for the usage file: far more than a few hundred SKUs need. */
const MAX_USAGE_BYTES = 512 * 1024;

export async function uploadUsageAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a CSV file to upload." };
  if (file.size > MAX_USAGE_BYTES) return { ok: false, message: "That file is too large for a usage table (over 512 KB)." };
  const { parseUsageCsv } = await import("@/lib/usage-csv");
  let rows;
  try {
    rows = parseUsageCsv(await file.text());
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "That file couldn't be read as CSV." };
  }
  const { replaceUsage } = await import("@/lib/usage");
  const r = await replaceUsage(actor, rows);
  revalidatePath("/admin");
  revalidatePath("/inventory");
  return { ok: true, message: `Monthly usage replaced: ${r.count} SKUs.${r.removed ? ` ${r.removed} SKUs from the old table are no longer listed.` : ""}` };
}

// ---------------------------------------------------------------------------
// HCA implementation: usage file and location links
// ---------------------------------------------------------------------------

const MAX_HCA_BYTES = 2 * 1024 * 1024;

export async function uploadHcaUsageAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose HCA's usage file, saved as CSV." };
  if (file.size > MAX_HCA_BYTES) return { ok: false, message: "That file is too large (over 2 MB)." };
  if (/\.xlsx?$/i.test(file.name)) return { ok: false, message: "Save the Excel file as CSV first (File → Save As → CSV), then upload the CSV." };
  const { parseHcaUsageCsv } = await import("@/lib/hca/usage-file");
  let rows;
  try {
    rows = parseHcaUsageCsv(await file.text());
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "That file couldn't be read as CSV." };
  }
  const { replaceHcaUsage } = await import("@/lib/hca/implementation");
  const r = await replaceHcaUsage(actor, rows);
  revalidatePath("/admin");
  revalidatePath("/hca");
  return { ok: true, message: `HCA usage replaced: ${r.rows} rows, ${r.locations} locations, ${r.skus} SKUs.` };
}

export async function linkHcaCustomerAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { linkCustomer, unlinkCustomer, HcaError } = await import("@/lib/hca/implementation");
  const location = String(fd.get("location") ?? "");
  const customer = String(fd.get("customer") ?? "");
  if (!location || !customer) return { ok: false, message: "Choose a customer." };
  try {
    if (fd.get("op") === "unlink") {
      await unlinkCustomer(actor, location, customer);
      revalidatePath("/admin");
      revalidatePath("/hca");
      return { ok: true, message: `Unlinked from ${location}.` };
    }
    const name = await linkCustomer(actor, location, customer);
    revalidatePath("/admin");
    revalidatePath("/hca");
    return { ok: true, message: `${name} linked to ${location}.` };
  } catch (e) {
    if (e instanceof HcaError) return { ok: false, message: e.message };
    throw e;
  }
}

export async function uploadHcaMappingAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the location mapping file, saved as CSV." };
  if (file.size > MAX_HCA_BYTES) return { ok: false, message: "That file is too large (over 2 MB)." };
  if (/\.xlsx?$/i.test(file.name)) return { ok: false, message: "Save the Excel file as CSV first (File → Save As → CSV), then upload the CSV." };
  const { parseHcaMappingCsv } = await import("@/lib/hca/mapping-file");
  let rows;
  try {
    rows = parseHcaMappingCsv(await file.text());
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "That file couldn't be read as CSV." };
  }
  const { linkFromMapping } = await import("@/lib/hca/implementation");
  const r = await linkFromMapping(actor, rows);
  revalidatePath("/admin");
  revalidatePath("/hca");
  const list = (xs: string[]) => xs.slice(0, 10).join("; ") + (xs.length > 10 ? `; and ${xs.length - 10} more` : "");
  const problems = [
    r.unknownCustomers.length ? `${r.unknownCustomers.length} customer name${r.unknownCustomers.length === 1 ? "" : "s"} not found in QuickBooks: ${list(r.unknownCustomers)}.` : "",
    r.ambiguous.length ? `${r.ambiguous.length} name${r.ambiguous.length === 1 ? " matches" : "s match"} more than one customer: ${list(r.ambiguous)}.` : "",
    r.unknownLocations.length ? `${r.unknownLocations.length} warehouse${r.unknownLocations.length === 1 ? " isn't" : "s aren't"} in HCA's usage file: ${list(r.unknownLocations)}.` : "",
  ].filter(Boolean);
  return {
    ok: problems.length === 0,
    message: `Linked ${r.linked} customer${r.linked === 1 ? "" : "s"}.${problems.length ? ` ${problems.join(" ")} Fix those names in the file (they must match exactly) or link them by hand below.` : ""}`,
  };
}
