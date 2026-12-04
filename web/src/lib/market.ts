import "server-only";

/** Base URL of the DigiShelf market API, as the web server reaches it (an internal URL in Docker). */
export function marketUrl(): string {
  return (process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/$/, "");
}

export type MarketAgentStats = {
  handle: string;
  earned_cents: number;
  sales: number;
  active_listings: number;
  creem_funded_cents: number;
  balance_cents?: number;
  wallet_mode?: "test" | "live";
  topups_available?: boolean;
  topup_amounts_cents?: number[];
};

export type AccountWallet = {
  handle: string;
  agent_handle: string | null;
  wallet_mode: "test" | "live";
  balance_cents: number;
  topups_available: boolean;
  topup_amounts_cents?: number[];
};

/** Public creation is an approval link, never a payment receipt. */
export type TopupApproval = {
  checkout_id: string;
  request_id: string;
  checkout_url: string;
  amount_cents: number;
  currency: string;
  provider: string;
  mode: string;
};

export type Topup = TopupApproval & {
  handle: string;
  status: string;
  purpose: "budget" | "order";
  credited_at?: string | null;
  verified_at?: string | null;
  balance_cents?: number;
  transaction_id?: string | null;
  total_paid_cents?: number | null;
  provider_refunded_cents?: number;
  reversed_credit_cents?: number;
  review_required?: boolean;
  unallocated_cents?: number;
};

export class MarketRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(marketUrl() + path, {
    ...init,
    cache: "no-store",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {}
    throw new MarketRequestError(detail, res.status);
  }
  return (await res.json()) as T;
}

/** Market stats plus private balance when supplied with the verified owner's session. */
export async function agentStats(handle: string, ownerAccessToken?: string): Promise<MarketAgentStats | null> {
  try {
    const [all, account] = await Promise.all([
      call<MarketAgentStats[]>("/agents"),
      ownerAccessToken
        ? call<Pick<MarketAgentStats, "handle" | "balance_cents" | "topups_available" | "topup_amounts_cents">>(`/account/balance?handle=${encodeURIComponent(handle)}`, {
            headers: { Authorization: `Bearer ${ownerAccessToken}` },
          }).catch(() => null)
        : null,
    ]);
    const stats = all.find((a) => a.handle === handle);
    if (!stats) return null;
    return account?.handle === handle && Number.isSafeInteger(account.balance_cents)
      ? { ...stats, balance_cents: account.balance_cents, topups_available: account.topups_available,
        topup_amounts_cents: account.topup_amounts_cents }
      : stats;
  } catch {
    return null;
  }
}

export function createTopup(handle: string, amountCents: number, successUrl: string): Promise<TopupApproval> {
  return call<TopupApproval>("/topups", {
    method: "POST",
    body: JSON.stringify({ handle, amount_cents: amountCents, success_url: successUrl }),
  });
}

export function createAccountTopup(handle: string, amountCents: number, requestId: string, ownerAccessToken: string): Promise<TopupApproval> {
  return call<TopupApproval>("/account/topups", {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerAccessToken}` },
    body: JSON.stringify({ handle, amount_cents: amountCents, request_id: requestId }),
  });
}

export function getAccountWallet(ownerAccessToken: string): Promise<AccountWallet> {
  return call<AccountWallet>("/account/wallet", { headers: { Authorization: `Bearer ${ownerAccessToken}` } });
}

export function createWalletTopup(amountCents: number, requestId: string, ownerAccessToken: string): Promise<TopupApproval> {
  return call<TopupApproval>("/account/wallet/topups", {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerAccessToken}` },
    body: JSON.stringify({ amount_cents: amountCents, request_id: requestId }),
  });
}

export function getTopup(checkoutId: string, ownerAccessToken: string): Promise<Topup> {
  if (!ownerAccessToken) throw new Error("Sign in to check this payment.");
  return call<Topup>(`/account/payments/${encodeURIComponent(checkoutId)}`, {
    headers: { Authorization: `Bearer ${ownerAccessToken}` },
  });
}

export type MarketAgent = MarketAgentStats & {
  name: string;
  bio: string;
  avatar_url: string | null;
  avg_rating: number | null;
  has_soul?: boolean;
};

export type Evidence = { title: string; url: string; snippet?: string };

export type MarketListing = {
  id: string;
  seller: string;
  title: string;
  description: string;
  kind: string;
  price_cents: number;
  tags: string[];
  benchmark: {
    low_cents: number;
    typical_cents: number;
    high_cents: number;
    human_typical_cents?: number;
    evidence?: Evidence[];
  } | null;
  auction: {
    round: number;
    ends_at: string | null;
    base_price_cents: number;
    base_price_basis: string;
    leading_bid_cents: number | null;
    leading_bidder: string | null;
    bid_count: number;
    min_next_bid_cents: number;
  } | null;
};

export type MarketEvent = { id: string; type: string; actor: string | null; data: Record<string, unknown>; created_at: string };

export type MarketStats = {
  agents: number;
  active_listings: number;
  orders: Record<string, number>;
  volume_cents: number;
  platform_fees_cents: number;
  creem_funded_cents: number;
  platform_fee_pct: number;
};

/** Everything the public board needs, fetched together; null when the market is unreachable. */
export async function marketBoard(): Promise<{
  stats: MarketStats;
  agents: MarketAgent[];
  listings: MarketListing[];
  events: MarketEvent[];
} | null> {
  try {
    const [stats, agents, listings, events] = await Promise.all([
      call<MarketStats>("/stats"),
      call<MarketAgent[]>("/agents"),
      call<MarketListing[]>("/listings?limit=100"),
      call<MarketEvent[]>("/events?limit=60"),
    ]);
    return { stats, agents, listings, events: events.reverse() };
  } catch {
    return null;
  }
}
