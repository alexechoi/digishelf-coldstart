"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";

export interface ScanSnippet {
  tag: string;
  body: string;
  meta: string;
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
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    completedRef.current = false;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduced) {
      const timer = window.setTimeout(() => {
        setProgress(1);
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

    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / durationMs));
      const frac = t === 1 ? 1 : readFraction(t);
      setProgress(frac);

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
  const snippet = snippets[Math.min(Math.floor(progress * snippets.length), snippets.length - 1)];

  const handleSkip = () => {
    if (!completedRef.current) {
      completedRef.current = true;
      onCompleteRef.current();
    }
  };

  return (
    <section className={embedded ? "spec-wait spec-wait-embedded" : "spec-wait"} aria-label={variant === "buyer" ? "Scanning draft and buyer evidence" : "Scanning and redacting local transcripts"}>
      <div className="spec-wait-paper">
        <div className={variant === "buyer" ? "spec-wait-art" : "spec-wait-art spec-scribe-art"} aria-hidden="true" />
        <h1 className="spec-heading">{variant === "buyer" ? "Reviewing your draft" : "Reading your review notes"}</h1>
        <p className="spec-help"><ShieldCheck size={16} aria-hidden="true" /> {subtitle}</p>
        <progress value={progress} max={1} aria-label={unitLabel} />
        <p className="spec-count">{count.toLocaleString("en-GB")} of {totalCount.toLocaleString("en-GB")} {unitLabel}</p>
        {snippet && <blockquote className="spec-excerpt"><strong>{snippet.tag}</strong><p>{snippet.body}</p><small>{snippet.meta}</small></blockquote>}
        {telemetryPills?.length ? <p className="spec-help">{telemetryPills.join(" · ")}</p> : null}
        <button type="button" className="spec-skip" onClick={handleSkip}>Skip scan <ArrowRight size={15} aria-hidden="true" /></button>
      </div>
    </section>
  );
}
