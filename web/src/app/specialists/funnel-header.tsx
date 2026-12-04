"use client";

import { ArrowLeft } from "lucide-react";

interface FunnelHeaderProps {
  step: number;
  totalSteps: number;
  canGoBack: boolean;
  onBack: () => void;
  label?: string;
  embedded?: boolean;
}

export function FunnelHeader({ step, totalSteps, canGoBack, onBack, label, embedded = false }: FunnelHeaderProps) {
  const pct = Math.max(0, Math.min(100, (step / totalSteps) * 100));

  return (
    <div
      data-funnel-header="true"
      className={
        embedded
          ? "w-full border-b border-[rgba(52,94,78,0.16)] bg-[#fbf4e7]/85"
          : "sticky top-[4.5rem] z-20 w-full border-b border-[#dfcbb5] bg-[#fbf4e7]/92 backdrop-blur supports-[backdrop-filter]:bg-[#fbf4e7]/88"
      }
    >
      <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between px-4 sm:px-6">
        <button
          type="button"
          aria-label="Back"
          disabled={!canGoBack}
          onClick={onBack}
          className="inline-flex min-h-12 min-w-12 -ms-2 shrink-0 items-center justify-center rounded-lg text-[#45605a] transition-colors hover:bg-[#e6efdf] hover:text-[#223b34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#245c4b] disabled:pointer-events-none disabled:opacity-35 cursor-pointer"
        >
          <ArrowLeft className="size-6" aria-hidden="true" />
        </button>

        <div
          role="progressbar"
          aria-label={label ?? `${step} of ${totalSteps}`}
          aria-valuemin={0}
          aria-valuemax={totalSteps}
          aria-valuenow={step}
          className="ms-1 me-4 flex min-w-0 flex-1 items-center"
        >
          <div className="relative flex h-3 w-full items-center overflow-hidden rounded-full bg-[#e3d7c6]">
            <div
              className="relative h-full rounded-full bg-[#245c4b] transition-[width] duration-700 ease-out motion-reduce:transition-none after:absolute after:inset-x-1.5 after:top-0.5 after:h-0.5 after:rounded-full after:bg-white/35"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        <span className="shrink-0 text-sm font-medium tabular-nums text-[#45605a]">
          {step} of {totalSteps}
        </span>
      </div>
    </div>
  );
}
