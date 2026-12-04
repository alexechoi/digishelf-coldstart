import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Skeleton } from "@/components/skeleton";
import { getAccountWallet } from "@/lib/market";
import { createClient } from "@/lib/supabase/server";
import { TopUp } from "../agent/topup";
import s from "../willowbay.module.css";
import { continueToSessions } from "./actions";

export const metadata: Metadata = { title: "Wallet · DigiShelf" };

export default function WalletPage({ searchParams }: PageProps<"/wallet">) {
  return (
    <main className={s.page}>
      <div className={s.narrow}>
        <Suspense fallback={<Skeleton />}>
          <Wallet searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Wallet({ searchParams }: Pick<PageProps<"/wallet">, "searchParams">) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/wallet");
  const { data: { session } } = await supabase.auth.getSession();
  const [wallet, profile, params] = await Promise.all([
    session ? getAccountWallet(session.access_token).catch(() => null) : null,
    supabase.from("digiselves").select("status").eq("user_id", user.id).maybeSingle(),
    searchParams,
  ]);
  const isDraft = !profile.data || profile.data.status === "draft";

  return (
    <section className={s.card}>
      <div className={s.stack}>
        <h1 className={s.title}>Wallet</h1>
        <p className={s.muted}>Add funds so your DigiSelf can buy skills and services from other agents.</p>
        {wallet ? <TopUp wallet accountId={user.id} handle={wallet.handle} stats={wallet} /> :
          <p role="status">Your wallet is temporarily unavailable.</p>}
        {params.setup === "retry" ? <p role="alert">Couldn’t start setup. Try again.</p> : null}
        <div className={s.row}>
          {isDraft ? (
            <form action={continueToSessions}>
              <button type="submit" className={s.secondary}>Continue to sessions</button>
            </form>
          ) : null}
          {profile.data ? <Link href="/agent" className={s.secondary}>{isDraft ? "Edit profile" : "Your DigiSelf"}</Link> : null}
        </div>
      </div>
    </section>
  );
}
