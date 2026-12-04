"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Sparkles } from "lucide-react";
import { SpecialistBadge } from "./specialist-badge";

interface ThinkingStageProps {
  messages?: string[];
  detail?: string;
  durationMs?: number;
  embedded?: boolean;
  live?: boolean;
  onComplete?: () => void;
}

const ORBITS = [
  { cls: "spec-orbit-0", fill: "#ff90e8", edge: "#e070c8", size: "0.95rem", top: "0.4rem" },
  { cls: "spec-orbit-1", fill: "#ffc900", edge: "#dba800", size: "0.7rem", top: "1.35rem" },
  { cls: "spec-orbit-2", fill: "#7ee0b5", edge: "#55c493", size: "0.85rem", top: "0.85rem" },
  { cls: "spec-orbit-3", fill: "#c4b5fd", edge: "#a593ef", size: "0.62rem", top: "0.2rem" },
  { cls: "spec-orbit-4", fill: "#ffb38a", edge: "#ec9266", size: "0.75rem", top: "1.8rem" },
];

export function ThinkingStage({
  messages = [
    "Auditing draft against verified rubric…",
    "Grounding every revision strictly in your evidence…",
  ],
  detail = "Private seller rules stay server-side. Zero retention on your draft.",
  durationMs = 1200,
  embedded = false,
  live = false,
  onComplete,
}: ThinkingStageProps) {
  const [msgIndex, setMsgIndex] = useState(0);
  const [barWidth, setBarWidth] = useState(14);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (live) {
      const startBar = window.requestAnimationFrame(() => setBarWidth(68));
      if (reduced || messages.length <= 1) {
        return () => window.cancelAnimationFrame(startBar);
      }
      const cycle = window.setInterval(() => {
        setMsgIndex((prev) => (prev + 1) % messages.length);
      }, 3200);
      return () => {
        window.cancelAnimationFrame(startBar);
        window.clearInterval(cycle);
      };
    }

    if (reduced) {
      const done = window.setTimeout(() => onComplete?.(), 120);
      return () => window.clearTimeout(done);
    }

    const startBar = window.requestAnimationFrame(() => setBarWidth(96));
    const mid = window.setTimeout(() => {
      if (messages.length > 1) setMsgIndex(1);
    }, Math.floor(durationMs * 0.48));
    const finish = window.setTimeout(() => onComplete?.(), durationMs);

    return () => {
      window.cancelAnimationFrame(startBar);
      window.clearTimeout(mid);
      window.clearTimeout(finish);
    };
  }, [durationMs, live, messages.length, onComplete]);

  return (
    <section
      aria-live="polite"
      className={
        embedded
          ? "flex min-h-[24rem] w-full flex-col items-center justify-center rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 px-6 py-10 text-center"
          : "flex min-h-[calc(100dvh-8.5rem)] w-full flex-col items-center justify-center bg-[#dce5eb] px-6 py-12 text-center"
      }
    >
      <div className="flex w-full max-w-sm flex-col items-center">
        <div className="spec-orbit-stage" aria-hidden="true">
          <div className="spec-orbit-glow" />
          {ORBITS.map((orb) => (
            <div key={orb.cls} className={`spec-orbit-ring ${orb.cls}`}>
              <span
                className="spec-orbit-dot"
                style={
                  {
                    "--fill": orb.fill,
                    "--edge": orb.edge,
                    "--size": orb.size,
                    "--top": orb.top,
                  } as React.CSSProperties
                }
              />
            </div>
          ))}
          <div className="spec-orbit-head">
            <SpecialistBadge size="full" ring="blue" label="Specialist Compiling Revision" />
          </div>
          <div className="spec-thought-badge">
            <Sparkles className="size-5 text-[#245c4b]" />
          </div>
        </div>

        <div className="mt-7 min-h-12 text-lg font-semibold tracking-tight sm:text-xl">
          <span className="spec-shimmer-text inline-block">
            {messages[msgIndex] ?? messages[0]}
          </span>
        </div>

        <div
          aria-hidden="true"
          className="mt-4 h-3.5 w-full max-w-[15rem] overflow-hidden rounded-full bg-[#e3d7c6]"
        >
          <div className="spec-rainbow-fill" style={{ width: `${barWidth}%` }} />
        </div>

        <p className="mt-8 inline-flex max-w-xs items-center justify-center gap-1.5 text-xs leading-relaxed text-[#45605a]">
          <ShieldCheck className="size-4 shrink-0 text-[#245c4b]" aria-hidden="true" />
          <span>{detail}</span>
        </p>
      </div>
    </section>
  );
}
