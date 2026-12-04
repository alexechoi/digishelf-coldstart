import type { Topup } from "@/lib/market";

export type TopupState = {
  id: string;
  message: string;
  polling: boolean;
  success: boolean;
  recheck: boolean;
};

type CheckResult = { topup?: Topup; error?: string; retryable?: boolean };
const euro = (cents: number) => `€${(cents / 100).toFixed(2)}`;
export const topupStorageKey = (accountId: string, handle: string) =>
  `digishelf:topup:${encodeURIComponent(accountId)}:${encodeURIComponent(handle)}`;

/** Privacy settings can deny sessionStorage access; confirmation still uses its
 * current, account-scoped in-memory reference and the provider return URL. */
export function storedTopup(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
export function rememberTopup(key: string, id: string): void {
  try { window.sessionStorage.setItem(key, id); } catch { /* current-run reference remains available */ }
}
export function forgetTopup(key: string): void {
  try { window.sessionStorage.removeItem(key); } catch { /* storage may be disabled */ }
}

export function topupState(id: string, payment: Topup): TopupState {
  const state = { id, message: "", polling: false, success: false, recheck: false };
  switch (payment.status) {
    case "pending": case "processing": case "verification_pending":
      return { ...state, message: "Confirming payment", polling: true };
    case "credited":
      return { ...state, message: `${euro(payment.amount_cents)} added to @${payment.handle}.`, success: true };
    case "paid": return { ...state, message: "Payment confirmed. Your order is in Purchased." };
    case "canceled": case "cancelled": return { ...state, message: "Checkout canceled. No payment confirmed." };
    case "expired": return { ...state, message: "Checkout expired. No payment confirmed." };
    case "refunded": return { ...state, message: "Payment refunded." };
    case "partially_refunded":
      return { ...state, message: "Payment partially refunded.", recheck: true };
    case "chargeback": return { ...state, message: "Payment disputed. Review your balance." };
    case "declined": return { ...state, message: "Payment declined." };
    case "payment_review": {
      const remaining = payment.unallocated_cents;
      return { ...state, message: Number.isSafeInteger(remaining) && (remaining ?? 0) > 0
        ? `Payment needs review. ${euro(remaining!)} remains with Creem.`
        : "Payment needs review.", recheck: true };
    }
    default: return { ...state, message: "Payment status unavailable. Recheck this payment.", recheck: true };
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** Only reads the same checkout; neither timeouts nor recovery can create a payment. */
export async function pollTopup({ id, handle, signal, check, onState, timeoutMs = 180_000,
  intervalMs = 3000, requestTimeoutMs = 20_000, now = Date.now, pause = wait }: {
  id: string; handle: string; signal: AbortSignal;
  check: (id: string) => Promise<CheckResult>; onState: (state: TopupState) => void;
  timeoutMs?: number; intervalMs?: number; requestTimeoutMs?: number;
  now?: () => number; pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  const deadline = now() + timeoutMs;
  const unavailable = () => ({ id, message: "Couldn't confirm this payment. Recheck the same payment.", polling: false, success: false, recheck: true });
  let failures = 0;
  if (signal.aborted) return;
  onState({ id, message: "Confirming payment", polling: true, success: false, recheck: false });
  while (!signal.aborted && now() < deadline) {
    // Server actions cannot be canceled after dispatch. Bound our wait and
    // detach their result so a late response never updates a new account/run.
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    let result: CheckResult | undefined;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => check(id)).catch(() => ({ error: "Connection unavailable", retryable: true })),
        pause(Math.min(requestTimeoutMs, deadline - now()), request.signal).then(() => undefined),
      ]);
    } finally {
      request.abort();
      signal.removeEventListener("abort", abort);
    }
    if (signal.aborted) return;
    if (result?.topup) {
      if (result.topup.handle !== handle) { onState(unavailable()); return; }
      failures = 0;
      const state = topupState(id, result.topup);
      onState(state);
      if (!state.polling) return;
    } else {
      failures++;
      if (result?.retryable === false || failures >= 3) { onState(unavailable()); return; }
    }
    if (now() < deadline) await pause(Math.min(intervalMs, deadline - now()), signal);
  }
  if (!signal.aborted) onState({ id, message: "Confirmation is taking longer. Recheck the same payment.", polling: false, success: false, recheck: true });
}
