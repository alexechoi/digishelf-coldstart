import { Skeleton } from "@/components/skeleton";
import { Suspense } from "react";
import type { Metadata } from "next";
import { IBM_Plex_Mono } from "next/font/google";
import { redirect } from "next/navigation";
import { loadFleet } from "@/lib/fleet";
import { getUser } from "@/lib/supabase/server";
import { FleetClient, type View } from "./fleet-client";
import { watchEndpoints } from "./watch/access";
import s from "./fleet.module.css";

export const metadata: Metadata = { title: "Fleet · DigiShelf" };

const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-fleet-mono" });

export default function FleetPage({ searchParams }: PageProps<"/fleet">) {
  return (
    <main className={`${s.page} ${mono.variable}`}>
      <div className={s.inner}>
        <Suspense fallback={<Skeleton />}>
          <Fleet searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Fleet({ searchParams }: { searchParams: PageProps<"/fleet">["searchParams"] }) {
  const user = await getUser();
  if (!user) redirect("/login?next=/fleet");
  const params = await searchParams;
  const requested = one(params.view);
  const view: View = requested === "console" || requested === "watch" ? requested : "harbor";

  let initial;
  try {
    initial = await loadFleet();
  } catch (e) {
    return <p className={`${s.notice} ${s.noticeErr}`}>Couldn&apos;t load the fleet: {(e as Error).message}</p>;
  }
  return <FleetClient initial={initial} view={view} watchableIds={[...watchEndpoints(user.id, process.env.FLEET_VNC_USER_IDS, process.env.FLEET_VNC_ENDPOINTS).keys()]} />;
}
