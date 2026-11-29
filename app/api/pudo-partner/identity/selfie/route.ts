import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function detectImageType(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function uploadPrivateImage(buffer: Buffer, uid: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      reject(new Error("Private image storage is not configured on the server."));
      return;
    }

    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    const publicId = randomUUID();
    const stream = cloudinary.uploader.upload_stream({
      folder: `pudo-partner-identity/${uid}`,
      public_id: publicId,
      resource_type: "image",
      type: "authenticated",
      overwrite: false,
    }, (error, result) => {
      if (error || !result?.public_id) {
        reject(new Error("The selfie could not be stored securely. Please try again."));
        return;
      }
      resolve(result.public_id);
    });
    Readable.from([buffer]).pipe(stream);
  });
}

export async function POST(request: Request) {
  const authorization = await authorizePudoPartner(request);
  if (!authorization.ok) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      return NextResponse.json({ error: "Select a selfie photograph." }, { status: 400 });
    }
    if (file.size < 1 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: "The selfie must be no larger than 5MB." }, { status: 413 });
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      return NextResponse.json({ error: "Use a JPG, PNG or WebP selfie photograph." }, { status: 400 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (detectImageType(buffer) !== file.type) {
      return NextResponse.json({ error: "The selected file is not a valid supported image." }, { status: 400 });
    }
    const assetId = await uploadPrivateImage(buffer, authorization.uid);
    return NextResponse.json({ assetId }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to upload selfie.";
    const status = message.includes("not configured") ? 503 : 400;
    return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
