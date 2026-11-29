import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DEC-048 legacy commercial terms are not part of the staging pricing model.
 * Staging transport pricing is configured by Admin in /admin/transport-pricing.
 */
export async function GET() {
  return NextResponse.json({
    error: "Legacy DEC-048 commercial terms are disabled in staging. Configure the Admin transport rate and applicable PUDO fees in the staging transport-pricing workspace.",
  }, { status: 410 });
}

export async function POST() {
  return NextResponse.json({
    error: "Legacy DEC-048 commercial terms are disabled in staging. Configure the Admin transport rate and applicable PUDO fees in the staging transport-pricing workspace.",
  }, { status: 410 });
}
