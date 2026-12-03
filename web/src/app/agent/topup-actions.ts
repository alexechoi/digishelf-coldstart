"use server";

import { headers } from "next/headers";
import { createTopup, getTopup, type Topup } from "@/lib/market";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { TOPUP_AMOUNTS_EUR } from "./topup-amounts";

async function myHandle(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("digiselves").select("handle, market_handle, status").maybeSingle();
  if (!data || data.status !== "live") return null;
  return data.market_handle ?? data.handle;
}

/** Start a Creem (sandbox) checkout that tops up the signed-in user's DigiSelf. */
export async function startTopup(amountEur: number): Promise<{ url?: string; checkoutId?: string; error?: string }> {
  if (!(TOPUP_AMOUNTS_EUR as readonly number[]).includes(amountEur)) return { error: "Pick one of the amounts." };
  const handle = await myHandle();
  if (!handle) return { error: "Your DigiSelf needs to be live before you can top it up." };
  const origin = publicOrigin(await headers());
  try {
    const t = await createTopup(handle, amountEur * 100, `${origin}/agent?topup=return`);
    return { url: t.checkout_url, checkoutId: t.checkout_id };
  } catch (e) {
    return { error: `Couldn't start the Creem checkout (${e instanceof Error ? e.message : "error"}).` };
  }
}

/** Status of one of the signed-in user's top-ups; asks the market, which asks Creem. */
export async function checkTopup(checkoutId: string): Promise<{ topup?: Topup; error?: string }> {
  if (!/^ch_[A-Za-z0-9]{6,64}$/.test(checkoutId)) return { error: "Unknown checkout." };
  const handle = await myHandle();
  if (!handle) return { error: "Not signed in." };
  try {
    const t = await getTopup(checkoutId);
    if (t.handle !== handle) return { error: "Unknown checkout." };
    return { topup: t };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "error" };
  }
}
