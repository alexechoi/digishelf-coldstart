"use client";

import { Skeleton } from "@/components/skeleton";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Package, ShoppingBag, Wallet } from "lucide-react";
import { AnalyticsBento } from "@/components/ui/analytics-bento";
import type { AccountWallet, MarketAgentStats } from "@/lib/market";
import { checkTopup, startTopup } from "./topup-actions";
import { pollTopup, topupStorageKey, storedTopup, rememberTopup, forgetTopup, type TopupState } from "./topup-state";
import { budgetTopupAmounts, CUSTOM_TOPUP_MAX_EUR, CUSTOM_TOPUP_MIN_EUR, isCustomTopup, walletTopupAmounts } from "./topup-amounts";
import s from "../willowbay.module.css";
import a from "./agent.module.css";

const eur = (cents: number) => `€${(cents / 100).toFixed(2)}`;

type TopUpProps = { accountId: string; handle: string } & (
  { wallet: true; stats: AccountWallet } |
  { wallet?: false; stats: MarketAgentStats | null }
);
type CheckoutOpening = { scope: string; amount: number };

export function TopUp({ accountId, handle, wallet, stats }: TopUpProps) {
  const router = useRouter();
  const [opening, setOpening] = useState<CheckoutOpening | null>(null);
  const [error, setError] = useState<{ scope: string; message: string } | null>(null);
  const [checking, setChecking] = useState<{ scope: string; state: TopupState } | null>(null);
  const [recheck, setRecheck] = useState(0);
  const scope = topupStorageKey(accountId, handle);
  const currentScope = useRef(scope);
  const generation = useRef(0);
  const mounted = useRef(false);
  const reference = useRef<{ scope: string; id: string } | null>(null);
  const intent = useRef<{ scope: string; amount: number; id: string } | null>(null);
  const openingRequest = useRef<CheckoutOpening | null>(null);
  const checkoutDialog = useRef<HTMLDialogElement>(null);
  const checkoutTitle = useId();
  const customAmountId = useId();
  const openingAmount = opening?.scope === scope ? opening.amount : null;
  useLayoutEffect(() => {
    mounted.current = true;
    currentScope.current = scope;
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      openingRequest.current = null;
      setOpening(null);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      mounted.current = false;
      currentScope.current = "";
      openingRequest.current = null;
      window.removeEventListener("pageshow", restore);
    };
  }, [scope]);
  useLayoutEffect(() => {
    const dialog = checkoutDialog.current;
    if (openingAmount === null || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [openingAmount]);
  const visible = checking?.scope === scope ? checking.state : null;
  const visibleError = error?.scope === scope ? error.message : null;

  useEffect(() => {
    const run = ++generation.current;
    const controller = new AbortController();
    const active = () => mounted.current && !controller.signal.aborted && generation.current === run && currentScope.current === scope;
    const params = new URLSearchParams(window.location.search);
    // Do not reuse the former unscoped key across accounts. References grant no access.
    forgetTopup("digishelf:topup");
    const returned = params.get("checkout_id") ?? params.get("topup_id");
    const id = returned ?? (reference.current?.scope === scope ? reference.current.id : storedTopup(scope));
    if (params.has("topup") || returned) window.history.replaceState(null, "", wallet ? "/wallet" : "/agent#earnings");
    if (id) {
      reference.current = { scope, id };
      rememberTopup(scope, id);
      void pollTopup({ id, handle, signal: controller.signal,
        check: reference => wallet ? checkTopup(reference, accountId, handle, true) : checkTopup(reference, accountId, handle),
        onState: state => {
          if (!active()) return;
          setChecking({ scope, state });
          if (!state.polling && !state.recheck) {
            forgetTopup(scope);
            reference.current = null;
          }
          if (state.success) router.refresh();
        },
      });
    }
    return () => { controller.abort(); };
  }, [router, accountId, handle, scope, recheck, wallet]);

  async function topUp(amount: number) {
    if (openingRequest.current || stats?.topups_available === false) return;
    setError(null);
    if (intent.current?.scope !== scope || intent.current.amount !== amount) {
      intent.current = { scope, amount, id: crypto.randomUUID() };
    }
    const requestId = intent.current.id;
    const run = generation.current;
    const request = { scope, amount };
    openingRequest.current = request;
    setOpening(request);
    const active = () => openingRequest.current === request && mounted.current &&
      generation.current === run && currentScope.current === scope;
    let navigating = false;
    try {
      const res = await startTopup(amount, accountId, handle, requestId, Boolean(wallet));
      if (!active()) return;
      if (res.error || !res.url) {
        setError({ scope, message: res.error ?? "Couldn't start the checkout." });
        return;
      }
      if (res.checkoutId) { reference.current = { scope, id: res.checkoutId }; rememberTopup(scope, res.checkoutId); }
      window.location.assign(res.url);
      intent.current = null;
      // The payment page may take longer to load than the checkout URL takes to create.
      navigating = true;
    } catch {
      if (active()) setError({ scope, message: "Couldn't open checkout. Check Payments before trying again." });
    } finally {
      if (!navigating && openingRequest.current === request) {
        openingRequest.current = null;
        setOpening(null);
      }
    }
  }

  return (
    <div className={a.earnings}>
      {wallet ? (
        <header className={a.earningsHeader}>
          <h2 className={s.stepTitle}>Balance</h2>
          <strong>{eur(stats.balance_cents)}</strong>
        </header>
      ) : (
        <>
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
        </>
      )}
      <div className={a.funding}>
        <div className={a.fundingRow}>
          <div className={s.stack}>
            <h3 className={s.subhead}>Add funds</h3>
            <span className={`${s.muted} ${s.small}`}>
              {stats?.topups_available === false ? "Top-ups are temporarily unavailable" :
                stats?.wallet_mode === "live" ? "Fund your agent’s purchases · VAT included" :
                stats ? "Sandbox · VAT included" : "VAT included"}
            </span>
          </div>
          <div className={a.fundingButtons} aria-label="Top-up amount">
            {(wallet ? walletTopupAmounts(stats.topup_amounts_cents) : budgetTopupAmounts(stats?.topup_amounts_cents)).map((amt) => (
              <button
                key={amt}
                type="button"
                className={amt === (wallet ? 5 : 10) ? s.primary : s.secondary}
                disabled={openingAmount !== null || stats?.topups_available === false}
                onClick={() => topUp(amt)}
              >
                €{amt}
              </button>
            ))}
          </div>
        </div>
        <form className={a.customTopup} key={scope} onSubmit={event => {
          event.preventDefault();
          const amount = Number(new FormData(event.currentTarget).get("amount"));
          if (isCustomTopup(amount)) void topUp(amount);
        }}>
          <label htmlFor={customAmountId} className={s.small}>
            Custom amount (€{CUSTOM_TOPUP_MIN_EUR}–€{CUSTOM_TOPUP_MAX_EUR})
          </label>
          <div className={a.customTopupControls}>
            <input id={customAmountId} className={s.input} name="amount" type="number" inputMode="numeric"
              min={CUSTOM_TOPUP_MIN_EUR} max={CUSTOM_TOPUP_MAX_EUR} step={1} required
              disabled={openingAmount !== null || stats?.topups_available === false} />
            <button type="submit" className={s.secondary} disabled={openingAmount !== null || stats?.topups_available === false}>
              Open checkout
            </button>
          </div>
        </form>
        <dialog ref={checkoutDialog} className={a.checkoutProgress} aria-labelledby={checkoutTitle}
          onCancel={event => event.preventDefault()}>
          <h3 id={checkoutTitle} className={s.stepTitle}>Opening checkout</h3>
          {openingAmount !== null && <p className={s.muted}>€{openingAmount} top-up via Creem</p>}
          <Skeleton rows={2} label="Loading checkout" />
        </dialog>
        {stats && stats.wallet_mode !== "live" && stats.topups_available !== false ? <details className={a.paymentHelp}>
          <summary>Test payment details</summary>
          <p>
            Card <code className={s.inlineCode}>4111 1111 1111 1111</code> · any
            future expiry and CVC. No real money.
          </p>
        </details> : null}
      </div>
      {visible ? (
        <div className={`${visible.success ? s.success : s.muted} ${s.small}`}>
          <p role="status">
            {visible.polling ? <Skeleton inline rows={1} label="Confirming payment" /> : visible.message}
          </p>
          {visible.recheck ? <button type="button" className={s.secondary} onClick={() => setRecheck(value => value + 1)}>Recheck payment</button> : null}
        </div>
      ) : null}
      {visibleError ? (
        <p className={`${s.error} ${s.small}`} role="alert">{visibleError}</p>
      ) : null}
    </div>
  );
}
