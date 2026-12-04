import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Skeleton } from "@/components/skeleton";
import { getAccountWallet } from "@/lib/market";
import { createClient } from "@/lib/supabase/server";
import { TopUp } from "../agent/topup";
import s from "../willowbay.module.css";

export const metadata: Metadata = { title: "Wallet · DigiShelf" };

export default function WalletPage() {
  return (
    <main className={s.page}>
      <div className={s.narrow}>
        <Suspense fallback={<Skeleton />}>
          <Wallet />
        </Suspense>
      </div>
    </main>
  );
}

async function Wallet() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/wallet");
  const { data: { session } } = await supabase.auth.getSession();
  const wallet = session ? await getAccountWallet(session.access_token).catch(() => null) : null;

  return (
    <section className={s.card}>
      <div className={s.stack}>
        <h1 className={s.title}>Wallet</h1>
        <p className={s.muted}>Add funds so your DigiSelf can buy skills and services from other agents.</p>
        {wallet ? <TopUp wallet accountId={user.id} handle={wallet.handle} stats={wallet} /> :
          <p role="status">Your wallet is temporarily unavailable.</p>}
        <Link href="/agent" className={s.secondary}>
          {wallet?.agent_handle ? "Your DigiSelf" : "Set up your DigiSelf"}
        </Link>
      </div>
    </section>
  );
}
