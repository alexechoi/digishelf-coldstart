"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/skeleton";
import w from "../willowbay.module.css";
import s from "./payment-controls.module.css";

type Authorization = { id: string; state: string; max_charge_cents: number; total_limit_cents: number; spent_cents: number; reserved_cents: number; expires_at: string };
type Payment = { checkout_id: string; purpose: string; status: string; amount_cents: number; verified_at?: string; checkout_url?: string; save_card?: boolean };
type Settings = { enabled: boolean; mode: string; authorizations: Authorization[]; payments: Payment[] };
const euro = (c: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(c / 100);
class PaymentRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function request(accountId: string, handle: string, signal: AbortSignal, body?: Record<string, unknown>) {
  const response = await fetch("/api/digiself/payments", { method: body ? "POST" : "GET", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    headers: { "Content-Type": "application/json", "X-DigiShelf-Account": accountId, "X-DigiShelf-Handle": handle },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new PaymentRequestError(typeof data.detail === "string" ? data.detail : data.error || "Payments unavailable.", response.status);
  return data;
}

export function PaymentControls({ accountId, handle }: { accountId: string; handle: string }) {
  // The inner boundary also resets state if a future caller omits its own key.
  return <OwnerPaymentControls key={`${accountId}:${handle}`} accountId={accountId} handle={handle} />;
}

function OwnerPaymentControls({ accountId, handle }: { accountId: string; handle: string }) {
  const lifetime = useRef({ active: false, version: 0 });
  const requests = useRef(new Set<AbortController>());
  const busyNow = useRef(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setupKey = useRef("");
  const [perCharge, setPerCharge] = useState("5");
  const [total, setTotal] = useState("20");
  const [accepted, setAccepted] = useState(false);
  const active = useCallback((version: number) => lifetime.current.active && lifetime.current.version === version, []);
  useLayoutEffect(() => {
    const life = lifetime.current, pending = requests.current;
    life.active = true;
    return () => {
      life.active = false; life.version++;
      for (const controller of pending) controller.abort();
      pending.clear();
    };
  }, []);
  const load = useCallback(async () => {
    if (!lifetime.current.active || busyNow.current) return;
    const version = ++lifetime.current.version;
    const controller = new AbortController(); requests.current.add(controller);
    try {
      const data = await request(accountId, handle, controller.signal);
      if (!active(version)) return;
      if (data.handle !== handle) throw new Error("Your account changed. Refresh payments.");
      setSettings(data); setError("");
    } catch (e) {
      if (active(version)) { setSettings(null); setAccepted(false); setError((e as Error).message); }
    } finally { requests.current.delete(controller); }
  }, [accountId, handle, active]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  const invalidate = useCallback(() => {
    lifetime.current.version++;
    for (const controller of requests.current) controller.abort();
    requests.current.clear(); busyNow.current = false;
    setSettings(null); setAccepted(false); setBusy(false); setError("");
  }, []);
  useEffect(() => {
    const revalidate = () => { invalidate(); void load(); };
    const hide = () => invalidate();
    const show = (event: PageTransitionEvent) => { if (event.persisted) revalidate(); };
    const visibility = () => { if (document.hidden) hide(); else revalidate(); };
    window.addEventListener("focus", revalidate);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [load, invalidate]);
  async function act(body: Record<string, unknown>) {
    if (busyNow.current || !lifetime.current.active) return;
    const version = ++lifetime.current.version;
    const controller = new AbortController(); requests.current.add(controller);
    busyNow.current = true; setBusy(true); setError("");
    try {
      const data = await request(accountId, handle, controller.signal, body);
      if (!active(version)) return;
      if (body.action === "setup") {
        const url = new URL(data.checkout_url);
        if (url.protocol !== "https:" || url.username || url.password || !/(^|\.)creem\.io$/.test(url.hostname)) throw new Error("Invalid Creem checkout link.");
        // Cookies may have changed in another tab without new React props.
        // Verify the initiating owner again before following a paid setup link.
        const current = await request(accountId, handle, controller.signal);
        if (!active(version)) return;
        if (current.handle !== handle) throw new PaymentRequestError("Your account changed. Refresh payments.", 409);
        window.location.assign(url.href); return;
      }
      const refreshed = await request(accountId, handle, controller.signal);
      if (!active(version)) return;
      if (refreshed.handle !== handle) throw new Error("Your account changed. Refresh payments.");
      setSettings(refreshed); setAccepted(false);
    } catch (e) {
      if (active(version)) {
        if (e instanceof PaymentRequestError && [401, 403, 409].includes(e.status)) { setSettings(null); setAccepted(false); }
        setError((e as Error).message);
      }
    } finally {
      requests.current.delete(controller);
      if (active(version)) { busyNow.current = false; setBusy(false); }
    }
  }
  const verified = settings?.payments?.filter(p => p.status === "credited" && p.save_card === true);
  return <section className={s.panel} aria-labelledby="payments-title">
    <header className={s.header}><h2 id="payments-title">Agent payments</h2><span>Creem · Test mode</span></header>
    {!settings && !error ? <Skeleton /> : null}
    {settings && !settings.enabled ? <p className={w.muted}>Card charges aren’t enabled here. You can fund your agent and approve individual purchases through Creem.</p> : null}
    {settings?.enabled ? <>
      <p className={w.muted}>Let your agent charge a saved card within limits you set.</p>
      <button type="button" className={w.secondary} disabled={busy} onClick={() => {
        if (!setupKey.current) setupKey.current = crypto.randomUUID();
        void act({ action: "setup", amount_cents: 500, request_id: setupKey.current });
      }}>Save card with Creem · {euro(500)}</button>
      <p className={s.note}>Adds {euro(500)} to your agent’s budget in the Creem test environment.</p>
      {verified?.length ? <form className={s.form} onSubmit={e => { e.preventDefault();
        const cents = (value: string) => /^\d+(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
        const charge = cents(perCharge), limit = cents(total);
        if (!Number.isSafeInteger(charge) || !Number.isSafeInteger(limit) || charge < 100 || limit < charge || limit > 50000) { setError("Use a per-charge limit of at least €1 and a total up to €500."); return; }
        const checkout = String(new FormData(e.currentTarget).get("checkout"));
        void act({ action: "authorize", setup_checkout_id: checkout, max_charge_cents: charge, total_limit_cents: limit, expires_in_hours: 24, accept_tax: accepted });
      }}>
        <label>Saved card<select name="checkout">{verified.map(p => <option value={p.checkout_id} key={p.checkout_id}>Creem checkout · {euro(p.amount_cents)}</option>)}</select></label>
        <div className={s.limits}><label>Per charge (€)<input type="number" min="1" max="500" step="0.01" value={perCharge} onChange={e => setPerCharge(e.target.value)} required /></label><label>Total for 24 hours (€)<input type="number" min="1" max="500" step="0.01" value={total} onChange={e => setTotal(e.target.value)} required /></label></div>
        <label className={s.consent}><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} required />I authorize my agent to charge this card within these pre-tax limits. Creem adds applicable tax.</label>
        <button type="submit" className={w.primary} disabled={busy || !accepted}>Authorize for 24 hours</button>
      </form> : null}
      {(settings.authorizations || []).map(a => <div className={s.authorization} key={a.id}>
        <div><strong>{euro(a.max_charge_cents)} per charge · {euro(a.total_limit_cents)} total</strong><small>{a.state} · {euro(a.spent_cents)} used · expires {new Date(a.expires_at).toLocaleString()}</small></div>
        {a.state === "active" ? <button type="button" className={w.secondary} disabled={busy} onClick={() => void act({ action: "revoke", authorization_id: a.id })}>Revoke</button> : null}
      </div>)}
    </> : null}
    {busy ? <Skeleton rows={1} label="Updating payments" /> : null}
    {error ? <p className={w.error} role="alert">{error} <button type="button" className={w.textButton} onClick={() => void load()}>Retry</button></p> : null}
  </section>;
}
