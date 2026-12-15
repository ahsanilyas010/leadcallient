import { NextResponse } from "next/server";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { DATA_ADMIN_ROLES } from "@/lib/auth/roles";
import { siteUrl } from "@/lib/site";
import { buildChromeExtensionFiles, createZipBuffer } from "@/lib/integrations/clipper";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) {
    return new NextResponse("Not allowed", { status: 403 });
  }

  const reqOrigin = (() => {
    try {
      return new URL(req.url).origin;
    } catch {
      return siteUrl();
    }
  })();

  const files = buildChromeExtensionFiles(reqOrigin || siteUrl());
  const zip = createZipBuffer(files);

  return new NextResponse(Buffer.from(zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="leadcallient-browser-clipper.zip"',
      "Cache-Control": "no-store",
    },
  });
}
