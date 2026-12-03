import { NextResponse } from "next/server";
import { loadFleet } from "@/lib/fleet";
import { getUser } from "@/lib/supabase/server";

/** Signed-in users only: every Boat VM in the agents environment with its DigiSelf and a live activity sample. */
export async function GET() {
  if (!(await getUser())) return NextResponse.json({ error: "sign in first" }, { status: 401 });
  try {
    return NextResponse.json(await loadFleet(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
