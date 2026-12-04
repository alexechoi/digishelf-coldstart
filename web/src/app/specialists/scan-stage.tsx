"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { SpecialistBadge } from "./specialist-badge";

export interface ScanSnippet {
  id: string;
  tag: string;
  accent: string;
  body: string;
  meta: string;
  align?: "left" | "right";
}

interface ScanStageProps {
  variant: "buyer" | "extract";
  snippets: ScanSnippet[];
  totalCount: number;
  unitLabel: string;
  subtitle: string;
  telemetryPills?: string[];
  durationMs?: number;
  embedded?: boolean;
  onComplete: () => void;
}

const SPARK_COLORS = ["#ffd166", "#ff9a3c", "#ff2d78"];

function readFraction(t: number): number {
  if (t < 0.78) return 0.9 * (1 - (1 - t / 0.78) ** 3);
  if (t < 0.9) return 0.9 + ((t - 0.78) / 0.12) * 0.03;
  return 0.93 + 0.07 * ((t - 0.9) / 0.1) ** 2;
}

export function ScanStage({
  variant,
  snippets,
  totalCount,
  unitLabel,
  subtitle,
  telemetryPills,
  durationMs = 2400,
  embedded = false,
  onComplete,
}: ScanStageProps) {
  const [progress, setProgress] = useState(0);
  const [milestone, setMilestone] = useState<0 | 1 | 2>(0);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  // Duplicate snippets so the vertical scroll track loops seamlessly.
  const loopItems = useMemo(() => {
    const base =
      snippets.length >= 6
        ? snippets
        : [
            ...snippets,
            ...snippets.map((s, idx) => ({ ...s, id: `${s.id}-r1-${idx}` })),
            ...snippets.map((s, idx) => ({ ...s, id: `${s.id}-r2-${idx}` })),
          ].slice(0, Math.max(8, snippets.length * 2));
    return [...base, ...base.map((s, idx) => ({ ...s, id: `${s.id}-dup-${idx}` }))];
  }, [snippets]);

  useEffect(() => {
    completedRef.current = false;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduced) {
      const timer = window.setTimeout(() => {
        setProgress(1);
        setMilestone(2);
        if (!completedRef.current) {
          completedRef.current = true;
          onCompleteRef.current();
        }
      }, 120);
      return () => window.clearTimeout(timer);
    }

    let rafId = 0;
    let finishTimer = 0;
    const start = performance.now();
    let currentMilestone: 0 | 1 | 2 = 0;

    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / durationMs));
      const frac = t === 1 ? 1 : readFraction(t);
      setProgress(frac);

      const nextMilestone: 0 | 1 | 2 = t === 1 ? 2 : frac >= 0.5 ? 1 : 0;
      if (nextMilestone > currentMilestone) {
        currentMilestone = nextMilestone;
        setMilestone(nextMilestone);
      }

      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        finishTimer = window.setTimeout(() => {
          if (!completedRef.current) {
            completedRef.current = true;
            onCompleteRef.current();
          }
        }, 420);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(finishTimer);
    };
  }, [durationMs]);

  const count = Math.round(progress * totalCount);
  const sparkCount = milestone === 2 ? 14 : milestone === 1 ? 8 : 0;

  const handleSkip = () => {
    if (!completedRef.current) {
      completedRef.current = true;
      onCompleteRef.current();
    }
  };

  return (
    <section
      aria-label={variant === "buyer" ? "Scanning draft and buyer evidence" : "Scanning and redacting local transcripts"}
      className={
        embedded
          ? "flex min-h-[34rem] w-full flex-col overflow-hidden rounded-3xl bg-gradient-to-b from-[#16272e] to-[#1e343c] text-[#fbf4e7]"
          : "flex min-h-[calc(100dvh-4.5rem)] w-full flex-col overflow-x-clip bg-gradient-to-b from-[#16272e] to-[#1e343c] text-[#fbf4e7]"
      }
    >
      <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 pt-10">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-[#fbf4e7]/15 bg-[#fbf4e7]/8 px-3 py-1 text-xs font-medium text-[#fbf4e7]/85">
          <ShieldCheck className="size-3.5 text-[#7ee0b5]" aria-hidden="true" />
          <span>{subtitle}</span>
        </div>

        <div className="text-center">
          <div className="text-[3.4rem]/none font-semibold tracking-tight tabular-nums text-[#fbf4e7]">
            <span className={milestone === 2 ? "spec-counter-land" : undefined}>
              {count.toLocaleString("en-GB")}
            </span>
          </div>
          <div className="mt-1.5 text-sm text-[#c7d6d2]">
            of {totalCount.toLocaleString("en-GB")} {unitLabel}
          </div>
        </div>

        <div
          role="progressbar"
          aria-label={`${count} of ${totalCount} ${unitLabel}`}
          aria-valuemin={0}
          aria-valuemax={totalCount}
          aria-valuenow={count}
          className="relative mt-6 w-full"
        >
          <div
            className={`h-4 w-full overflow-hidden rounded-full bg-white/15 ${
              milestone === 2 ? "spec-bar-land" : milestone === 1 ? "spec-bar-pop" : ""
            }`}
          >
            <div
              className="relative h-full overflow-hidden rounded-full"
              style={{
                width: `${progress * 100}%`,
                backgroundImage: "linear-gradient(90deg, #f0a448, #d9643a 55%, #b8425c)",
              }}
            >
              <div className="absolute inset-x-2 top-1 h-1 rounded-full bg-white/30" />
              {milestone === 2 ? <span className="spec-bar-shine" /> : null}
            </div>
          </div>

          {sparkCount > 0 ? (
            <span
              key={milestone}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 size-0"
              style={{ insetInlineStart: `${progress * 100}%` }}
            >
              {Array.from({ length: sparkCount }, (_, i) => (
                <span
                  key={i}
                  className={milestone === 2 ? "spec-burst" : "spec-spark"}
                  style={
                    {
                      "--a": `${(360 * i) / sparkCount + 18}deg`,
                      "--c": SPARK_COLORS[i % SPARK_COLORS.length],
                    } as React.CSSProperties
                  }
                />
              ))}
            </span>
          ) : null}
        </div>

        {telemetryPills && telemetryPills.length > 0 ? (
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {telemetryPills.map((pill) => (
              <span
                key={pill}
                className="rounded-full border border-white/12 bg-white/8 px-2.5 py-1 font-mono text-[11px] text-[#e5e5e5]"
              >
                {pill}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {/* Vertical scrolling faded snippets behind the sweeping #5099f9 scanline */}
      <div
        aria-hidden="true"
        className="mx-auto mt-7 w-full max-w-md flex-1 px-6 pb-4"
        style={{ minHeight: "19rem", maxHeight: "26rem" }}
      >
        <div className="relative h-full w-full" style={{ minHeight: "19rem" }}>
          {/* Base dim track */}
          <div className="spec-scan-viewport absolute inset-0 opacity-55">
            <div className="spec-scan-track absolute inset-x-0 top-0 flex flex-col gap-2.5">
              {loopItems.map((item) => (
                <div
                  key={item.id}
                  className={`flex max-w-[88%] flex-col rounded-2xl px-3.5 py-2.5 ${
                    item.align === "right"
                      ? "self-end rounded-ee-md bg-[#123338] text-[#e9f5f2]"
                      : "self-start rounded-es-md bg-[#1c232d] text-[#e9edef]"
                  }`}
                >
                  <span
                    className="font-mono text-[11px] font-semibold leading-tight"
                    style={{ color: item.accent }}
                  >
                    {item.tag}
                  </span>
                  <span className="mt-0.5 text-[13px] leading-snug break-words">{item.body}</span>
                  <span className="mt-1 self-end font-mono text-[10px] leading-none opacity-45">
                    {item.meta}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Magnified illuminated lens track */}
          <div className="spec-scan-lens spec-scan-viewport absolute inset-0 z-10">
            <div className="spec-scan-track absolute inset-x-0 top-0 flex flex-col gap-2.5">
              {loopItems.map((item) => (
                <div
                  key={`${item.id}-lit`}
                  className={`spec-scan-lit flex max-w-[88%] flex-col rounded-2xl px-3.5 py-2.5 ${
                    item.align === "right"
                      ? "self-end rounded-ee-md bg-[#153e44] text-white"
                      : "self-start rounded-es-md bg-[#202a37] text-white"
                  }`}
                >
                  <span
                    className="font-mono text-[11px] font-semibold leading-tight"
                    style={{ color: item.accent }}
                  >
                    {item.tag}
                  </span>
                  <span className="mt-0.5 text-[13px] leading-snug break-words">{item.body}</span>
                  <span className="mt-1 self-end font-mono text-[10px] leading-none opacity-65">
                    {item.meta}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Sweeping pine-teal scanline + floating specialist rider */}
          <div className="spec-scanline pointer-events-none absolute inset-x-0 z-20 h-0">
            <div
              className="absolute left-1/2 top-1/2 h-24 w-[116%] -translate-x-1/2 -translate-y-1/2"
              style={{
                background:
                  "radial-gradient(ellipse 50% 55% at center, rgba(126, 224, 181, 0.28), transparent 70%)",
                mixBlendMode: "screen",
              }}
            />
            <div
              className="absolute left-1/2 top-1/2 h-[2px] w-[106%] -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                background:
                  "linear-gradient(to right, transparent, #7ee0b5 22%, #7ee0b5 78%, transparent)",
                boxShadow: "0 0 12px 1px rgba(126, 224, 181, 0.5)",
              }}
            />
            <div className="absolute left-1/2 top-1/2 size-12 -translate-x-1/2 -translate-y-1/2">
              <div className="spec-rider-sway size-full">
                <div className="spec-rider size-full">
                  <SpecialistBadge size="full" ring="white" label="Specialist Scanner" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Skip affordance */}
      <div className="mx-auto flex w-full max-w-md justify-center px-6 pb-8 pt-2">
        <button
          type="button"
          onClick={handleSkip}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white/75 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
        >
          <span>Skip scan</span>
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
