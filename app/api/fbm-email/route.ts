import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { sendFbmEmail } from "@/lib/amazon/fbm-email";
import { todayCentral } from "@/lib/metrics/filters";

// Daily email of yesterday's Remedium FBM shipments, called by the host's
// scheduler (vercel.json, 13:10 UTC: 7:10 Central in winter, 8:10 in summer,
// after the 6:25 / 7:25 Veeqo sync) with "Authorization: Bearer <CRON_SECRET>".

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16 || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!authorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await sendFbmEmail({ today: todayCentral() }));
  } catch (e) {
    return NextResponse.json({ status: "failed", error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
