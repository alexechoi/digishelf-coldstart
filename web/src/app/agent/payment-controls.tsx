"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/skeleton";
import w from "../willowbay.module.css";
import s from "./payment-controls.module.css";

type Authorization = { id: string; state: string; max_charge_cents: number; total_limit_cents: number; spent_cents: number; reserved_cents: number; expires_at: string };
type Payment = { checkout_id: string; purpose: string; status: string; amount_cents: number; verified_at?: string; checkout_url?: string; save_card?: boolean };
type Settings = { enabled: boolean; mode: string; authorizations: Authorization[]; payments: Payment[] };
const euro = (c: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(c / 100);
async function request(body?: Record<string, unknown>) {
  const response = await fetch("/api/digiself/payments", { method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(30000),
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : data.error || "Payments unavailable.");
  return data;
}
export function PaymentControls() {
  const generation = useRef(0);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [setupKey, setSetupKey] = useState("");
  const [perCharge, setPerCharge] = useState("5");
  const [total, setTotal] = useState("20");
  const [accepted, setAccepted] = useState(false);
  const load = useCallback(async () => {
    const version = ++generation.current;
    try { const data = await request(); if (version === generation.current) { setSettings(data); setError(""); } }
    catch (e) { if (version === generation.current) setError((e as Error).message); }
  }, []);
  useEffect(() => {
    const version = ++generation.current;
    request().then(data => { if (version === generation.current) setSettings(data); }).catch(e => { if (version === generation.current) setError(e.message); });
    return () => { generation.current++; };
  }, []);
  useEffect(() => {
    const onFocus = () => { if (!busy) void load(); };
    window.addEventListener("focus", onFocus); return () => window.removeEventListener("focus", onFocus);
  }, [busy, load]);
  async function act(body: Record<string, unknown>) {
    if (busy) return; generation.current++; setBusy(true); setError("");
    try {
      const data = await request(body);
      if (body.action === "setup") {
        const url = new URL(data.checkout_url);
        if (url.protocol !== "https:" || !/(^|\.)creem\.io$/.test(url.hostname)) throw new Error("Invalid Creem checkout link.");
        window.location.assign(url.href); return;
      }
      await load(); setAccepted(false);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const verified = settings?.payments?.filter(p => p.status === "credited" && p.save_card === true);
  return <section className={s.panel} aria-labelledby="payments-title">
    <header className={s.header}><h2 id="payments-title">Agent payments</h2><span>Creem · Test mode</span></header>
    {!settings && !error ? <Skeleton /> : null}
    {settings && !settings.enabled ? <p className={w.muted}>Card charges aren’t enabled here. You can fund your agent and approve individual purchases through Creem.</p> : null}
    {settings?.enabled ? <>
      <p className={w.muted}>Let your agent charge a saved card within limits you set.</p>
      <button type="button" className={w.secondary} disabled={busy} onClick={() => {
        let key = setupKey;
        if (!key) { key = crypto.randomUUID(); setSetupKey(key); }
        void act({ action: "setup", amount_cents: 500, request_id: key });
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
