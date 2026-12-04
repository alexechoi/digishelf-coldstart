"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BuyerFlow } from "./buyer-flow";
import { SellerFlow } from "./seller-flow";
import { DEMO_SPECIALIST, type SpecialistCapsuleMeta } from "./specialists-data";
import "./specialists.css";

type StudioMode = "buyer" | "extract";

export function SpecialistsStudio({
  liveSpecialists = [],
}: {
  liveSpecialists?: SpecialistCapsuleMeta[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const mode: StudioMode = searchParams.get("mode") === "extract" ? "extract" : "buyer";

  const allSpecialists: SpecialistCapsuleMeta[] =
    liveSpecialists.length > 0 ? [...liveSpecialists, DEMO_SPECIALIST] : [DEMO_SPECIALIST];

  const modeToggle = (
    <header className="spec-workshop">
      <div className="spec-workshop-intro">
        <h1>Specialists</h1>
        <p>Bring a draft for a second opinion, or turn your own review notes into a specialist.</p>
        <nav className="spec-modes" aria-label="Specialist tools">
          <Link href="/specialists" replace scroll={false} aria-current={mode === "buyer" ? "page" : undefined}>Review a draft</Link>
          <Link href="/specialists?mode=extract" replace scroll={false} aria-current={mode === "extract" ? "page" : undefined}>Create a specialist</Link>
        </nav>
      </div>
    </header>
  );

  if (mode === "extract") {
    return (
      <SellerFlow
        modeToggleSlot={modeToggle}
        onSwitchToBuyer={() => router.replace("/specialists", { scroll: false })}
      />
    );
  }

  return (
    <BuyerFlow
      specialists={allSpecialists}
      liveLoading={false}
      modeToggleSlot={modeToggle}
    />
  );
}
