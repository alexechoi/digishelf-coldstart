"use client";

import Link from "next/link";
import { useContext, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { BuyerFlow } from "../specialists/buyer-flow";
import { SellerFlow } from "../specialists/seller-flow";
import {
  DEMO_SPECIALIST,
  type SpecialistCapsuleMeta,
} from "../specialists/specialists-data";
import { AdvanceSetupStep } from "./tabs";
import "../specialists/specialists.css";

interface DigiSelfSkillsPanelProps {
  handle: string | null;
  sessionCount: number;
  liveSpecialists: SpecialistCapsuleMeta[];
  showContinueToLaunch: boolean;
}

export function DigiSelfSkillsPanel({
  handle,
  sessionCount,
  liveSpecialists,
  showContinueToLaunch,
}: DigiSelfSkillsPanelProps) {
  const [mode, setMode] = useState<"extract" | "buyer">("extract");
  const advance = useContext(AdvanceSetupStep);

  const allSpecialists: SpecialistCapsuleMeta[] =
    liveSpecialists.length > 0 ? [...liveSpecialists, DEMO_SPECIALIST] : [DEMO_SPECIALIST];

  const modeToggle = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div
        role="tablist"
        aria-label="DigiSelf Skills Studio mode"
        className="grid w-full grid-cols-2 items-center gap-1 rounded-2xl border border-[rgba(52,94,78,0.2)] bg-[#e6efdf]/85 p-1 sm:inline-flex sm:w-auto sm:rounded-full"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "extract"}
          onClick={() => setMode("extract")}
          className={`rounded-xl px-3 py-2 text-center text-xs font-semibold leading-tight transition-all sm:rounded-full sm:px-4 sm:text-sm cursor-pointer ${
            mode === "extract"
              ? "bg-[#245c4b] text-[#fffdf3] shadow-xs"
              : "text-[#33554a] hover:text-[#223b34]"
          }`}
        >
          Extract My Specialist (Local-First)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "buyer"}
          onClick={() => setMode("buyer")}
          className={`rounded-xl px-3 py-2 text-center text-xs font-semibold leading-tight transition-all sm:rounded-full sm:px-4 sm:text-sm cursor-pointer ${
            mode === "buyer"
              ? "bg-[#245c4b] text-[#fffdf3] shadow-xs"
              : "text-[#33554a] hover:text-[#223b34]"
          }`}
        >
          Preview Buyer Loop
        </button>
      </div>

      <Link
        href={mode === "extract" ? "/specialists?mode=extract" : "/specialists"}
        className="inline-flex items-center gap-1 text-xs font-semibold text-[#245c4b] underline underline-offset-4 hover:text-[#173a2f]"
      >
        <span>Full-screen Studio</span>
        <ArrowUpRight className="size-3.5" aria-hidden="true" />
      </Link>
    </div>
  );

  if (mode === "buyer") {
    return (
      <BuyerFlow
        embedded={true}
        specialists={allSpecialists}
        liveLoading={false}
        modeToggleSlot={modeToggle}
      />
    );
  }

  return (
    <SellerFlow
      embedded={true}
      ownerHandle={handle ?? undefined}
      sessionCount={sessionCount}
      modeToggleSlot={modeToggle}
      onSwitchToBuyer={() => setMode("buyer")}
      onContinueToLaunch={showContinueToLaunch ? () => advance?.("skills") : undefined}
    />
  );
}
