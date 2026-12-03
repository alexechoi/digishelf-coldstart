import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Skip static assets, images, the upload script and the token-authenticated CLI API.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|upload.sh|api/sessions|api/market|api/village|api/health|willowbay/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
