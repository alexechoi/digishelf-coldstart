"use client";
import { useEffect, useState } from "react";
import { phaseOf, type FleetVM } from "@/lib/fleet-types";
import { Desktop } from "./desktop";
import s from "./watch.module.css";

type Order = {
  id: string; listing_title: string; buyer: string; seller: string; status: string;
  steps: { type: string; actor: string; at: string }[];
};
const labels: Record<string, string> = {
  pending: "Awaiting delivery", delivered: "Awaiting review", completed: "Completed",
  disputed: "Disputed", refunded: "Refunded",
  "order.placed": "Placed the order", "order.delivered": "Delivered the work",
  "order.completed": "Accepted the delivery", "order.disputed": "Disputed the delivery",
  "order.resolved": "Resolved the dispute",
};

function handleOf(vm: FleetVM) {
  return vm.digiself?.marketHandle ?? vm.digiself?.handle ?? vm.name.replace(/^digiself-/, "");
}

export function Watch({ vms, watchableIds }: { vms: FleetVM[]; watchableIds: string[] }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [selected, setSelected] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const [feed, setFeed] = useState("Loading order history…");
  const order = orders.find(item => item.id === selected) ?? orders[0];
  const active = vms.filter(vm => vm.sandboxId && watchableIds.includes(vm.sandboxId) && phaseOf(vm) === "sailing");
  const shown = active.filter(vm => open.includes(vm.key));

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    async function refresh() {
      clearTimeout(timer);
      if (busy || document.hidden || controller.signal.aborted) return;
      busy = true;
      try {
        const query = selected ? "?selected=" + encodeURIComponent(selected) : "";
        const res = await fetch("/api/market/workflows" + query, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (!res.ok) throw new Error();
        const data: Order[] = await res.json();
        if (!controller.signal.aborted) {
          setOrders(data);
          setSelected(prev => prev || data[0]?.id || "");
          setFeed("");
        }
      } catch {
        if (!controller.signal.aborted) setFeed("Order history unavailable. Retrying…");
      } finally {
        busy = false;
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [selected]);

  return <section className={s.watch} aria-label="Fleet workflow viewer">
    <div className={s.heading}><h2>Workflow watch</h2><span>Market orders</span></div>
    <div className={s.board}>
      <nav className={s.orders} aria-label="Recent workflows">
        <h3>Recent workflows</h3>
        {orders.map(item => <button key={item.id} aria-pressed={item.id === order?.id} onClick={() => setSelected(item.id)}>
          <strong>{item.listing_title}</strong><small>{labels[item.status] ?? item.status}</small>
        </button>)}
        {!orders.length && <p>{feed || "No orders yet."}</p>}
      </nav>
      <section className={s.detail} aria-label="Selected workflow">
        {orders.length > 0 && feed && <p role="status">{feed}</p>}
        {order ? <>
          <div className={s.title}><h3>{order.listing_title}</h3><span>{labels[order.status] ?? order.status}</span></div>
          <div className={s.pair}>
            <div><small>Buyer</small><strong>@{order.buyer}</strong></div>
            <b aria-hidden="true">→</b>
            <div><small>Seller</small><strong>@{order.seller}</strong></div>
          </div>
          <ol className={s.steps}>{order.steps.map((step, index) => <li key={index}>
            <time dateTime={step.at} title={new Date(step.at).toLocaleString()}>{new Date(step.at).toLocaleString(undefined, {month:"short", day:"numeric", hour:"2-digit", minute:"2-digit"})}</time>
            <div><strong>{labels[step.type] ?? step.type}</strong><small>@{step.actor}</small></div>
          </li>)}</ol>
          {!order.steps.length && <p>No recorded transitions for this order.</p>}
        </> : <p>A buyer’s request, the seller’s delivery and the final outcome will appear here.</p>}
      </section>
    </div>
    <div className={s.heading}><h2>Boat desktops</h2>
      {active.length > 0 && <button onClick={() => setOpen(shown.length === active.length ? [] : active.map(vm => vm.key))}>{shown.length === active.length ? "Close all" : "Watch all"}</button>}
    </div>
    <div className={s.roster}>
      {vms.map(vm => {
        const handle = handleOf(vm);
        const participant = order && [order.buyer, order.seller].includes(handle);
        const available = active.includes(vm);
        return <button key={vm.key} disabled={!available} aria-pressed={shown.includes(vm)}
          data-participant={Boolean(participant)} onClick={() => setOpen(prev => prev.includes(vm.key) ? prev.filter(id => id !== vm.key) : [...prev, vm.key])}>
          <strong>@{handle}</strong><small>{participant ? (handle === order.buyer ? "Buyer · " : "Seller · ") : ""}
          {available ? (shown.includes(vm) ? "Watching" : "Open desktop") : phaseOf(vm) !== "sailing" ? vm.state : "No viewer access"}</small>
        </button>;
      })}
      {!vms.length && <p>No Boats reported by the fleet.</p>}
    </div>
    <div className={s.wall}>{shown.map(vm => <Desktop key={vm.key} id={vm.sandboxId!} name={"@" + handleOf(vm)}
      onClose={() => setOpen(prev => prev.filter(id => id !== vm.key))} />)}</div>
  </section>;
}
