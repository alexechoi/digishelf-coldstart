"use client";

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

  const handleModeChange = (next: StudioMode) => {
    const url = next === "extract" ? "/specialists?mode=extract" : "/specialists";
    router.replace(url, { scroll: false });
  };

  const modeToggle = (
    <div className="flex justify-start">
      <div
        role="tablist"
        aria-label="Specialists Studio mode"
        className="grid w-full grid-cols-2 items-center gap-1 rounded-2xl border border-[#e5e5e5] bg-[#f5f5f5] p-1 sm:inline-flex sm:w-auto sm:rounded-full"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "buyer"}
          onClick={() => handleModeChange("buyer")}
          className={`rounded-xl px-3 py-2 text-center text-xs font-semibold leading-tight transition-all sm:rounded-full sm:px-4 sm:text-sm cursor-pointer ${
            mode === "buyer"
              ? "bg-[#171717] text-[#fafafa] shadow-xs"
              : "text-[#525252] hover:text-[#0a0a0a]"
          }`}
        >
          Audit &amp; Upgrade Draft (Buyer)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "extract"}
          onClick={() => handleModeChange("extract")}
          className={`rounded-xl px-3 py-2 text-center text-xs font-semibold leading-tight transition-all sm:rounded-full sm:px-4 sm:text-sm cursor-pointer ${
            mode === "extract"
              ? "bg-[#171717] text-[#fafafa] shadow-xs"
              : "text-[#525252] hover:text-[#0a0a0a]"
          }`}
        >
          Extract Specialist (Seller, Local-First)
        </button>
      </div>
    </div>
  );

  if (mode === "extract") {
    return (
      <SellerFlow
        modeToggleSlot={modeToggle}
        onSwitchToBuyer={() => handleModeChange("buyer")}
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
