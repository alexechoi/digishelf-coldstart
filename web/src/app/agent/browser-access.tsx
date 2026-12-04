import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { browserAccess, type BrowserAccess } from "@/lib/market";
import w from "../willowbay.module.css";

async function openCheckout(form: FormData) {
  "use server";
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: { session } } = await supabase.auth.getSession();
  if (!user || user.id !== form.get("owner") || !session) redirect("/agent?browser_access=changed#browser");
  let checkout: BrowserAccess;
  try {
    checkout = await browserAccess(session.access_token, "checkout");
  } catch {
    redirect("/agent?browser_access=error#browser");
  }
  if (checkout.checkout_url) redirect(checkout.checkout_url);
  redirect("/agent#browser");
}

export function BrowserAccessPanel({ owner, payment, outcome }: {
  owner: string; payment: BrowserAccess | null; outcome: unknown;
}) {
  if (!payment || !payment.checkout_available && payment.status !== "paid") {
    return <p>Live checkout is temporarily unavailable.</p>;
  }
  if (payment.status === "paid") return (
    <div className={w.stack}>
      <p>Browser access is active for this account.</p>
      <a className={w.link} href="/willowbay/index.html#village">Open DigiSelf chat →</a>
    </div>
  );
  const pending = payment.status === "creating" || payment.status === "pending";
  return (
    <div className={w.stack}>
      <p>A one-time purchase unlocks the Boat browser and live viewer in your DigiSelf chat. Creem shows the price before you pay.</p>
      {outcome === "error" || outcome === "changed" ? <p role="status">Checkout could not start. Check your payment status before trying again.</p> : null}
      {pending ? <p role="status">Waiting for Creem to confirm payment.</p> : null}
      {payment.status === "partially_refunded" ? <p>Browser access is paused after a partial refund.</p> : null}
      {payment.checkout_url ? <a className={w.link} href={payment.checkout_url}>Continue to Creem checkout →</a> : null}
      {pending ? <a className={w.link} href="/agent?browser_access=return#browser">Check payment status →</a> : null}
      {!pending && payment.status !== "partially_refunded" ? (
        <form action={openCheckout}>
          <input type="hidden" name="owner" value={owner} />
          <button type="submit" className={w.primary}>Buy browser access</button>
        </form>
      ) : null}
    </div>
  );
}
