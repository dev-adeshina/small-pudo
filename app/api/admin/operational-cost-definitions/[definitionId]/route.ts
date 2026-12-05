import { NextResponse } from "next/server";

function retired() {
  return NextResponse.json(
    { error: "Operational cost definitions are retired in the staging workflow. Configure transport pricing in Admin instead." },
    { status: 410 }
  );
}
export async function GET() { return retired(); }
export async function PATCH() { return retired(); }
