import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function disabled() {
  return NextResponse.json({
    error: "The pre-canonical shipment draft workflow is disabled in staging. Create and manage canonical shipments through /account/shipments.",
  }, { status: 410 });
}

export async function GET() { return disabled(); }
export async function POST() { return disabled(); }
export async function PATCH() { return disabled(); }
export async function DELETE() { return disabled(); }
