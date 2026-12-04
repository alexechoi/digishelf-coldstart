"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";

interface ThinkingStageProps {
  messages?: string[];
  detail?: string;
  durationMs?: number;
  embedded?: boolean;
  live?: boolean;
  onComplete?: () => void;
}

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
    <section className={embedded ? "spec-wait spec-wait-embedded" : "spec-wait"}>
      <div className="spec-wait-paper" role="status">
        <div className="spec-wait-art spec-scribe-art" aria-hidden="true" />
        <h2 className="spec-heading">{messages[msgIndex] ?? messages[0]}</h2>
        <progress aria-hidden="true" value={live ? undefined : barWidth} max={100} />
        <p className="spec-help"><ShieldCheck size={16} aria-hidden="true" /> {detail}</p>
      </div>
    </section>
  );
}
