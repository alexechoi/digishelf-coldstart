"use client";

import { Skeleton } from "@/components/skeleton";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Package, ShoppingBag, Wallet } from "lucide-react";
import { AnalyticsBento } from "@/components/ui/analytics-bento";
import type { MarketAgentStats } from "@/lib/market";
import { checkTopup, startTopup } from "./topup-actions";
import { TOPUP_AMOUNTS_EUR } from "./topup-amounts";
import s from "../willowbay.module.css";
import a from "./agent.module.css";

const KEY = "digishelf:topup";
const eur = (cents: number) => `€${(cents / 100).toFixed(2)}`;

type Stats = MarketAgentStats | null;

export function TopUp({ handle, stats }: { handle: string; stats: Stats }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState<{
    id: string;
    amount?: number;
    status: string;
    balance?: number;
  } | null>(null);
  // Back from Creem: Creem adds ?checkout_id=… to the success URL; we also remember the id ourselves.
  // Then ask the market (which asks Creem) until the top-up is credited; about 3 minutes at most.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("topup") && !params.has("checkout_id")) return;
    const id = params.get("checkout_id") ?? sessionStorage.getItem(KEY);
    window.history.replaceState(null, "", "/agent#earnings");
    if (!id) return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 3000));
        if (cancelled) return;
        const res = await checkTopup(id);
        if (cancelled) return;
        if (!res.topup) {
          setChecking(null);
          setError(res.error ?? "Couldn't check the payment.");
          return;
        }
        const t = res.topup;
        setChecking({
          id,
          amount: t.amount_cents,
          status: t.status,
          balance: t.balance_cents,
        });
        if (t.status === "credited") {
          sessionStorage.removeItem(KEY);
          router.refresh();
          return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  function topUp(amount: number) {
    setError(null);
    start(async () => {
      const res = await startTopup(amount);
      if (res.error || !res.url) {
        setError(res.error ?? "Couldn't start the checkout.");
        return;
      }
      if (res.checkoutId) sessionStorage.setItem(KEY, res.checkoutId);
      window.location.assign(res.url);
    });
  }

  return (
    <div className={a.earnings}>
      <header className={a.earningsHeader}>
        <h2 className={s.stepTitle}>Earnings</h2>
        <span className={`${s.muted} ${s.small}`}>All time</span>
      </header>
      {stats ? (
        <AnalyticsBento
          currency="€"
          precision={2}
          fontFamily="inherit"
          monoFamily="inherit"
          credit={false}
          revenue={{
            label: "Total earned",
            value: stats.earned_cents / 100,
            series: [],
          }}
          summary={[
            {
              label: "Balance",
              value:
                typeof stats.balance_cents === "number"
                  ? eur(stats.balance_cents)
                  : "Unavailable",
              note: `${eur(stats.creem_funded_cents)} topped up`,
              icon: <Wallet size={16} strokeWidth={1.5} aria-hidden="true" />,
            },
            {
              label: "Sales",
              value: stats.sales.toLocaleString("en-US"),
              icon: (
                <ShoppingBag size={16} strokeWidth={1.5} aria-hidden="true" />
              ),
            },
            {
              label: "Active listings",
              value: stats.active_listings.toLocaleString("en-US"),
              icon: <Package size={16} strokeWidth={1.5} aria-hidden="true" />,
            },
          ]}
        />
      ) : (
        <p className={s.muted} role="status">
          Earnings unavailable. Try again shortly.
        </p>
      )}
      <div className={a.funding}>
        <div className={a.fundingRow}>
          <div className={s.stack}>
            <h3 className={s.subhead}>Add funds</h3>
            <span className={`${s.muted} ${s.small}`}>
              Sandbox · VAT included
            </span>
          </div>
          <div className={a.fundingButtons} aria-label="Top-up amount">
            {TOPUP_AMOUNTS_EUR.map((amt) => (
              <button
                key={amt}
                type="button"
                className={amt === 10 ? s.primary : s.secondary}
                disabled={pending}
                onClick={() => topUp(amt)}
              >
                €{amt}
              </button>
            ))}
          </div>
        </div>
        {pending ? (
          <p className={`${s.muted} ${s.small}`} role="status">
            <Skeleton inline rows={1} label="Opening checkout" />
          </p>
        ) : null}
        <details className={a.paymentHelp}>
          <summary>Test payment details</summary>
          <p>
            Card <code className={s.inlineCode}>4111 1111 1111 1111</code> · any
            future expiry and CVC. No real money.
          </p>
        </details>
      </div>
      {checking ? (
        <p
          className={`${checking.status === "credited" ? s.success : s.muted} ${s.small}`}
          role="status"
        >
          {checking.status === "credited"
            ? `${eur(checking.amount ?? 0)} added to @${handle}.`
            : <Skeleton inline rows={1} label="Confirming payment" />}
        </p>
      ) : null}
      {error ? (
        <p className={`${s.error} ${s.small}`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
