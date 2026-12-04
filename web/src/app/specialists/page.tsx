import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/skeleton";
import { marketUrl } from "@/lib/market";
import { parseLiveSpecialists, type SpecialistCapsuleMeta } from "./specialists-data";
import { SpecialistsStudio } from "./specialists-studio";

export const metadata: Metadata = {
  title: "Hosted Specialists · DigiShelf",
  description:
    "Audit drafts against verified black-box specialist capsules or extract local-first conditional rules from your own review transcripts.",
};

async function fetchLiveSpecialists(): Promise<SpecialistCapsuleMeta[]> {
  try {
    const res = await fetch(`${marketUrl()}/listings?limit=50`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2_500),
    });
    if (!res.ok) return [];
    return parseLiveSpecialists(await res.json());
  } catch {
    return [];
  }
}

async function SpecialistsLoader() {
  const liveSpecialists = await fetchLiveSpecialists();
  return <SpecialistsStudio liveSpecialists={liveSpecialists} />;
}

export default function SpecialistsPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-6 py-12">
          <Skeleton rows={4} label="Loading Hosted Specialists Studio" />
        </main>
      }
    >
      <SpecialistsLoader />
    </Suspense>
  );
}
