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
        className="grid w-full grid-cols-2 items-center gap-1 rounded-2xl border border-[rgba(52,94,78,0.2)] bg-[#e6efdf]/85 p-1 sm:inline-flex sm:w-auto sm:rounded-full"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "buyer"}
          onClick={() => handleModeChange("buyer")}
          className={`rounded-xl px-3 py-2 text-center text-xs font-semibold leading-tight transition-all sm:rounded-full sm:px-4 sm:text-sm cursor-pointer ${
            mode === "buyer"
              ? "bg-[#245c4b] text-[#fffdf3] shadow-xs"
              : "text-[#33554a] hover:text-[#223b34]"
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
              ? "bg-[#245c4b] text-[#fffdf3] shadow-xs"
              : "text-[#33554a] hover:text-[#223b34]"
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
