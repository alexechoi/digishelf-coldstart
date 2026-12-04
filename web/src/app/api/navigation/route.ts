import { getUser } from "@/lib/supabase/server";
import { navigationItems } from "../../navigation";

export async function GET() {
  return Response.json(navigationItems(Boolean(await getUser())), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
