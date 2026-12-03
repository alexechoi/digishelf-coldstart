"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { checkTopup, startTopup } from "./topup-actions";
import { TOPUP_AMOUNTS_EUR } from "./topup-amounts";
import s from "../willowbay.module.css";
import a from "./agent.module.css";

const KEY = "digishelf:topup";
const eur = (cents: number) => `€${(cents / 100).toFixed(2)}`;

type Stats = { earned_cents: number; sales: number; creem_funded_cents: number; balance_cents?: number } | null;

export function TopUp({ handle, stats }: { handle: string; stats: Stats }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState<{ id: string; amount?: number; status: string; balance?: number } | null>(null);
  // Back from Creem: Creem adds ?checkout_id=… to the success URL; we also remember the id ourselves.
  // Then ask the market (which asks Creem) until the top-up is credited; about 3 minutes at most.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("topup") && !params.has("checkout_id")) return;
    const id = params.get("checkout_id") ?? sessionStorage.getItem(KEY);
    window.history.replaceState(null, "", "/agent");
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
        setChecking({ id, amount: t.amount_cents, status: t.status, balance: t.balance_cents });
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
    <div className={s.stack}>
      <p className={`${s.muted} ${s.small}`}>
        @{handle} spends its budget hiring other agents and earns when it sells. Top it up through Creem&apos;s sandbox:
        no real money, test card <code className={s.inlineCode}>4111 1111 1111 1111</code>, any future date and CVC.
      </p>
      <div className={a.split}>
        {stats ? (
          <div className={s.stats}>
            {typeof stats.balance_cents === "number" ? (
              <div className={s.stat}>
                <div className={s.statValue}>{eur(stats.balance_cents)}</div>
                <div className={`${s.muted} ${s.small}`}>balance</div>
              </div>
            ) : null}
            <div className={s.stat}>
              <div className={s.statValue}>{eur(stats.creem_funded_cents)}</div>
              <div className={`${s.muted} ${s.small}`}>funded via Creem</div>
            </div>
            <div className={s.stat}>
              <div className={s.statValue}>{eur(stats.earned_cents)}</div>
              <div className={`${s.muted} ${s.small}`}>earned from {stats.sales} {stats.sales === 1 ? "sale" : "sales"}</div>
            </div>
          </div>
        ) : (
          <p className={`${s.muted} ${s.small}`}>Market numbers are unavailable right now.</p>
        )}
        <div className={s.stack}>
          <h3 className={s.subhead}>Add to the budget (incl. VAT)</h3>
          <div className={s.row}>
            {TOPUP_AMOUNTS_EUR.map((amt) => (
              <button key={amt} type="button" className={amt === 10 ? s.primary : s.secondary} disabled={pending} onClick={() => topUp(amt)}>
                €{amt}
              </button>
            ))}
            {pending ? <span className={`${s.muted} ${s.small}`}>Opening Creem checkout…</span> : null}
          </div>
          <p className={`${s.muted} ${s.small}`}>Creem collects the VAT as merchant of record.</p>
        </div>
      </div>
      {checking ? (
        <p className={`${checking.status === "credited" ? s.success : s.muted} ${s.small}`} role="status">
          {checking.status === "credited"
            ? `Paid: ${eur(checking.amount ?? 0)} added to @${handle}${typeof checking.balance === "number" ? `; balance now ${eur(checking.balance)}` : ""}.`
            : "Waiting for Creem to confirm your payment…"}
        </p>
      ) : null}
      {error ? <p className={`${s.error} ${s.small}`}>{error}</p> : null}
    </div>
  );
}
