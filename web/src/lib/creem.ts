import "server-only";

const origins = {
  test: "https://test-api.creem.io",
  live: "https://api.creem.io",
};

const completedStatuses = new Set(["paid", "refunded", "partialRefund", "chargedBack"]);

type Transaction = {
  id: string;
  currency: string;
  status: string;
  createdAt: number;
  paid: number | null;
  refunded: number | null;
};

type CurrencyTotals = {
  currency: string;
  payments: number;
  collected: number;
  refunded: number;
  chargedBack: number;
  incomplete: boolean;
};

function readAmount(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid CREEM transaction amount");
  }
  return value;
}

function readTransaction(item: Record<string, unknown>, mode: keyof typeof origins): Transaction {
  const { id, currency, status, created_at: createdAt } = item;
  const expectedMode = mode === "live" ? "prod" : "test";
  if (
    (item.mode !== expectedMode && !(mode === "test" && item.mode === "sandbox")) ||
    typeof id !== "string" ||
    typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
    typeof status !== "string" ||
    typeof createdAt !== "number" || !Number.isFinite(new Date(createdAt).getTime())
  ) {
    throw new Error("Invalid CREEM transaction");
  }

  return {
    id,
    currency,
    status,
    createdAt,
    paid: readAmount(item.amount_paid),
    refunded: readAmount(item.refunded_amount),
  };
}

function summarize(transactions: Transaction[]): CurrencyTotals[] {
  const totalsByCurrency = new Map<string, CurrencyTotals>();

  for (const transaction of transactions) {
    const { currency, status, paid, refunded } = transaction;
    if (!completedStatuses.has(status)) continue;

    const totals = totalsByCurrency.get(currency) ?? {
      currency, payments: 0, collected: 0, refunded: 0, chargedBack: 0, incomplete: false,
    };
    totalsByCurrency.set(currency, totals);
    totals.payments += 1;

    if (paid === null || (status === "partialRefund" && refunded === null)) {
      totals.incomplete = true;
      continue;
    }

    const refund = status === "refunded" ? paid : Math.min(refunded ?? 0, paid);
    totals.collected += paid;
    totals.refunded += refund;
    if (status === "chargedBack") totals.chargedBack += paid - refund;
  }

  return [...totalsByCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export async function readCreemEarnings() {
  const apiKey = process.env.CREEM_API_KEY?.trim();
  if (!apiKey) return { state: "disconnected" } as const;

  const mode = process.env.CREEM_MODE?.trim() || "test";
  if (mode !== "test" && mode !== "live") throw new Error("Invalid CREEM mode");

  const url = new URL("/v1/transactions/search", origins[mode]);
  url.searchParams.set("page_size", "100");
  const productId = process.env.CREEM_PRODUCT_ID?.trim();
  if (productId) url.searchParams.set("product_id", productId);

  const transactions = new Map<string, Transaction>();
  const signal = AbortSignal.timeout(15000);
  let page = 1;

  while (true) {
    url.searchParams.set("page_number", String(page));
    const response = await fetch(url.toString(), {
      headers: { "x-api-key": apiKey, accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error(`CREEM transaction search returned ${response.status}`);

    const { items, pagination } = await response.json();
    if (!Array.isArray(items) || pagination?.current_page !== page) {
      throw new Error("Invalid CREEM transaction search response");
    }

    for (const item of items) {
      const transaction = readTransaction(item, mode);
      if (!transactions.has(transaction.id)) transactions.set(transaction.id, transaction);
    }

    const nextPage = pagination.next_page;
    if (nextPage === null) break;
    if (nextPage !== page + 1) throw new Error("Invalid CREEM pagination");
    page = nextPage;
  }

  const payments = [...transactions.values()];
  payments.sort((a, b) => b.createdAt - a.createdAt);

  return {
    state: "connected",
    mode,
    productId,
    totals: summarize(payments),
    recent: payments.slice(0, 15),
  } as const;
}
