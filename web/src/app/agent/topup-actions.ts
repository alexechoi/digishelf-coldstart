"use server";

import { headers } from "next/headers";
import { createTopup, getTopup, type Topup, MarketRequestError } from "@/lib/market";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { TOPUP_AMOUNTS_EUR } from "./topup-amounts";

async function myAccount(): Promise<{ id: string; handle: string; accessToken: string } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("digiselves").select("handle, market_handle, status").eq("user_id", user.id).maybeSingle();
  if (!data || data.status !== "live") return null;
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) return null;
  return { id: user.id, handle: data.market_handle ?? data.handle, accessToken: session.access_token };
}

/** Start a Creem (sandbox) checkout that tops up the signed-in user's DigiSelf. */
export async function startTopup(amountEur: number, expectedAccountId: string, expectedHandle: string): Promise<{ url?: string; checkoutId?: string; error?: string }> {
  if (!(TOPUP_AMOUNTS_EUR as readonly number[]).includes(amountEur)) return { error: "Pick one of the amounts." };
  const account = await myAccount();
  if (!account || account.id !== expectedAccountId || account.handle !== expectedHandle) return { error: "Your account changed. Refresh before adding funds." };
  const origin = publicOrigin(await headers());
  try {
    const t = await createTopup(account.handle, amountEur * 100, `${origin}/agent?topup=return`);
    return { url: t.checkout_url, checkoutId: t.checkout_id };
  } catch (e) {
    return { error: `Couldn't start the Creem checkout (${e instanceof Error ? e.message : "error"}).` };
  }
}

/** Status of one of the signed-in user's top-ups; asks the market, which asks Creem. */
export async function checkTopup(checkoutId: string, expectedAccountId: string, expectedHandle: string): Promise<{ topup?: Topup; error?: string; retryable?: boolean }> {
  if (!/^(?:ch|pay)_[A-Za-z0-9]{6,64}$/.test(checkoutId)) return { error: "Unknown checkout.", retryable: false };
  const account = await myAccount();
  if (!account || account.id !== expectedAccountId || account.handle !== expectedHandle) return { error: "Your account changed. Refresh to check this payment.", retryable: false };
  try {
    const t = await getTopup(checkoutId, account.accessToken);
    if (t.handle !== account.handle) return { error: "Unknown checkout.", retryable: false };
    return { topup: t };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "error",
      retryable: !(e instanceof MarketRequestError) || e.status === 408 || e.status === 429 || e.status >= 500 };
  }
}
