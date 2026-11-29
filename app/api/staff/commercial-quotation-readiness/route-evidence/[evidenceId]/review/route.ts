import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Legacy commercial route-distance review is not part of staging DEC-047.
 * PUDO-to-PUDO operational coverage is reviewed as service_coverage evidence;
 * Google Maps road distance is calculated separately for transport pricing.
 */
export async function GET() {
  return NextResponse.json({
    error: "Legacy commercial route-distance review is disabled in staging. Use operational service-coverage evidence for DEC-047 and Google Maps route snapshots for transport pricing.",
  }, { status: 410 });
}

export async function POST() {
  return NextResponse.json({
    error: "Legacy commercial route-distance review is disabled in staging. Use operational service-coverage evidence for DEC-047 and Google Maps route snapshots for transport pricing.",
  }, { status: 410 });
}
