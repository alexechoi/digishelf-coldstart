import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { readCreemEarnings } from "@/lib/creem";
import { canViewEarnings } from "@/lib/earnings-access";
import { getUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Earnings · DigiShelf" };

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const statusLabels: Record<string, string> = {
  paid: "Paid",
  partialRefund: "Partially refunded",
  refunded: "Refunded",
  chargedBack: "Chargeback",
  pending: "Pending",
  uncollectible: "Uncollectible",
  declined: "Declined",
  canceled: "Cancelled",
  void: "Void",
};

function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(amount / 100);
}

const panelClass = "rounded-xl border border-zinc-200 p-5 dark:border-zinc-800";
const mutedClass = "text-sm text-zinc-600 dark:text-zinc-400";
const cellClass = "px-4 py-3";

export default function EarningsPage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-6 py-16">
      <Suspense fallback={<p className={mutedClass}>Loading earnings…</p>}>
        <Earnings />
      </Suspense>
    </main>
  );
}

async function Earnings() {
  await connection();
  const user = await getUser();
  if (!user) redirect("/login?next=/earnings");
  if (!canViewEarnings(user.id)) notFound();

  const earnings = await readCreemEarnings().catch(() => ({ state: "unavailable" }) as const);

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Earnings</h1>
          <p className={mutedClass}>
            {earnings.state === "connected"
              ? `CREEM · ${earnings.mode === "test" ? "Test mode" : "Live mode"} · ${earnings.productId ? "DigiShelf product" : "Store total"}`
              : "CREEM"}
          </p>
        </div>
        {earnings.state !== "disconnected" && (
          <form action="/earnings">
            <button type="submit" className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700">
              Refresh
            </button>
          </form>
        )}
      </header>

      {earnings.state === "disconnected" && (
        <p className={`${panelClass} ${mutedClass}`}>Waiting for the CREEM API key.</p>
      )}
      {earnings.state === "unavailable" && (
        <p className={`${panelClass} ${mutedClass}`} role="alert">
          CREEM earnings are temporarily unavailable. Refresh to try again.
        </p>
      )}
      {earnings.state === "connected" && (
        <>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">All-time sales</h2>
            <p className={mutedClass}>
              Sales include tax charged at checkout. Refunds and chargebacks are deducted before CREEM fees and
              payout adjustments.
            </p>
            {earnings.totals.length ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {earnings.totals.map(({ currency, collected, refunded, chargedBack, payments, incomplete }) => (
                  <article key={currency} className={panelClass}>
                    <h3 className="text-sm font-semibold">{currency}</h3>
                    <p className="mt-1 text-2xl font-semibold tabular-nums">
                      {incomplete ? "Unavailable" : money(collected - refunded - chargedBack, currency)}
                    </p>
                    <p className={mutedClass}>Sales after reversals</p>
                    <dl className="mt-4 space-y-2 text-sm tabular-nums">
                      <div className="flex justify-between gap-2"><dt>Payments</dt><dd>{payments}</dd></div>
                      <div className="flex justify-between gap-2"><dt>Collected</dt><dd>{incomplete ? "—" : money(collected, currency)}</dd></div>
                      <div className="flex justify-between gap-2"><dt>Refunds</dt><dd>{incomplete ? "—" : money(refunded, currency)}</dd></div>
                      <div className="flex justify-between gap-2"><dt>Chargebacks</dt><dd>{incomplete ? "—" : money(chargedBack, currency)}</dd></div>
                    </dl>
                    {incomplete && <p className={`mt-3 ${mutedClass}`}>CREEM is missing a payment or refund amount.</p>}
                  </article>
                ))}
              </div>
            ) : (
              <p className={`${panelClass} ${mutedClass}`}>No completed payments yet.</p>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Recent transactions</h2>
            {earnings.recent.length ? (
              <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full whitespace-nowrap text-left text-sm">
                  <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr>
                      <th scope="col" className={cellClass}>Date (UTC)</th>
                      <th scope="col" className={cellClass}>Status</th>
                      <th scope="col" className={`${cellClass} text-right`}>Amount paid</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {earnings.recent.map(({ id, currency, status, createdAt, paid }) => (
                      <tr key={id}>
                        <td className={cellClass}>{dateFormat.format(createdAt)}</td>
                        <td className={cellClass}>{statusLabels[status] ?? status}</td>
                        <td className={`${cellClass} text-right tabular-nums`}>
                          {paid === null ? "—" : `${money(paid, currency)} ${currency}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={mutedClass}>No CREEM transactions yet.</p>
            )}
          </section>
        </>
      )}
    </>
  );
}
