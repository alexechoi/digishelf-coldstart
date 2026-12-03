import { NextResponse } from "next/server";
import { loadAgentsOverview } from "@/lib/agents";
import { getUser } from "@/lib/supabase/server";

/** Signed-in users only: every DigiSelf with its live Boat sandbox state. */
export async function GET() {
  if (!(await getUser())) return NextResponse.json({ error: "sign in first" }, { status: 401 });
  try {
    return NextResponse.json(await loadAgentsOverview(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
