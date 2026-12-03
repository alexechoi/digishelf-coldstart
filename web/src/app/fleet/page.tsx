import { Suspense } from "react";
import type { Metadata } from "next";
import { IBM_Plex_Mono } from "next/font/google";
import { redirect } from "next/navigation";
import { loadFleet } from "@/lib/fleet";
import { getUser } from "@/lib/supabase/server";
import { FleetClient, type View } from "./fleet-client";
import s from "./fleet.module.css";

export const metadata: Metadata = { title: "Fleet · DigiShelf" };

const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-fleet-mono" });

export default function FleetPage({ searchParams }: PageProps<"/fleet">) {
  return (
    <main className={`${s.page} ${mono.variable}`}>
      <div className={s.inner}>
        <Suspense fallback={<p className={s.loading}>$ boat ls · loading the fleet…</p>}>
          <Fleet searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Fleet({ searchParams }: { searchParams: PageProps<"/fleet">["searchParams"] }) {
  if (!(await getUser())) redirect("/login?next=/fleet");
  const params = await searchParams;
  const view: View = one(params.view) === "console" ? "console" : "harbor";
  const demoRaw = Number.parseInt(one(params.demo) ?? "", 10);
  const demo = Number.isFinite(demoRaw) ? Math.max(0, Math.min(500, demoRaw)) : 0;

  let initial;
  try {
    initial = await loadFleet();
  } catch (e) {
    return <p className={`${s.notice} ${s.noticeErr}`}>Couldn&apos;t load the fleet: {(e as Error).message}</p>;
  }
  return <FleetClient initial={initial} view={view} demo={demo} />;
}
