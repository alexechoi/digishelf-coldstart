"use server";

import { createAccountTopup, createWalletTopup, getAccountWallet, getTopup, type Topup, MarketRequestError } from "@/lib/market";
import { createClient } from "@/lib/supabase/server";
import { TOPUP_AMOUNTS_EUR, isCustomTopup, walletTopupAmounts } from "./topup-amounts";

async function myAccount(wallet: boolean): Promise<{ id: string; handle: string; accessToken: string; amounts: readonly number[] } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) return null;
  if (wallet) {
    const account = await getAccountWallet(session.access_token);
    return { id: user.id, handle: account.handle, accessToken: session.access_token,
      amounts: walletTopupAmounts(account.topup_amounts_cents) };
  }
  const { data } = await supabase.from("digiselves").select("handle, market_handle, status").eq("user_id", user.id).maybeSingle();
  if (!data || data.status !== "live") return null;
  return { id: user.id, handle: data.market_handle ?? data.handle, accessToken: session.access_token, amounts: TOPUP_AMOUNTS_EUR };
}

/** Start a checkout for the signed-in user's wallet. */
export async function startTopup(amountEur: number, expectedAccountId: string, expectedHandle: string, requestId: string, wallet = false): Promise<{ url?: string; checkoutId?: string; error?: string }> {
  if (!Number.isSafeInteger(amountEur) || amountEur < 1) return { error: "Pick one of the amounts." };
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return { error: "Refresh to start a new checkout." };
  try {
    const account = await myAccount(wallet);
    if (!account || account.id !== expectedAccountId || account.handle !== expectedHandle) return { error: "Your account changed. Refresh before adding funds." };
    if (!account.amounts.includes(amountEur) && !isCustomTopup(amountEur)) return { error: "Pick one of the amounts." };
    const t = wallet ? await createWalletTopup(amountEur * 100, requestId, account.accessToken)
      : await createAccountTopup(account.handle, amountEur * 100, requestId, account.accessToken);
    return { url: t.checkout_url, checkoutId: t.checkout_id };
  } catch (e) {
    return { error: `Couldn't start the Creem checkout (${e instanceof Error ? e.message : "error"}).` };
  }
}

/** Status of one of the signed-in user's top-ups; asks the market, which asks Creem. */
export async function checkTopup(checkoutId: string, expectedAccountId: string, expectedHandle: string, wallet = false): Promise<{ topup?: Topup; error?: string; retryable?: boolean }> {
  if (!/^(?:ch|pay)_[A-Za-z0-9]{6,64}$/.test(checkoutId)) return { error: "Unknown checkout.", retryable: false };
  try {
    const account = await myAccount(wallet);
    if (!account || account.id !== expectedAccountId || account.handle !== expectedHandle) return { error: "Your account changed. Refresh to check this payment.", retryable: false };
    const t = await getTopup(checkoutId, account.accessToken);
    if (t.handle !== account.handle) return { error: "Unknown checkout.", retryable: false };
    return { topup: t };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "error",
      retryable: !(e instanceof MarketRequestError) || e.status === 408 || e.status === 429 || e.status >= 500 };
  }
}
