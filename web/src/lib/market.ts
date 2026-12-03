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
};

export type Topup = {
  checkout_id: string;
  checkout_url: string;
  handle: string;
  amount_cents: number;
  status: "pending" | "credited" | string;
  credited_at?: string | null;
  balance_cents?: number;
};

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
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

/** Public market stats for one agent, or null if the market doesn't know it (or is unreachable). */
export async function agentStats(handle: string): Promise<MarketAgentStats | null> {
  try {
    const all = await call<MarketAgentStats[]>("/agents");
    return all.find((a) => a.handle === handle) ?? null;
  } catch {
    return null;
  }
}

export function createTopup(handle: string, amountCents: number, successUrl: string): Promise<Topup> {
  return call<Topup>("/topups", {
    method: "POST",
    body: JSON.stringify({ handle, amount_cents: amountCents, success_url: successUrl }),
  });
}

export function getTopup(checkoutId: string): Promise<Topup> {
  return call<Topup>(`/topups/${encodeURIComponent(checkoutId)}`);
}
