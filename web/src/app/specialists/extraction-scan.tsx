"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";

export interface ScanSnippet {
  id: string;
  tag: string;
  accent: string;
  body: string;
  meta: string;
  align?: "left" | "right";
}

interface ExtractionScanProps {
  snippets: ScanSnippet[];
  totalCount: number;
  unitLabel: string;
  subtitle: string;
  durationMs?: number;
  embedded?: boolean;
  onEdit?: () => void;
  onComplete: (origin?: string) => void;
}

const SPARK_COLORS = ["#f7e7b4", "#7ee0b5", "#d2efe0"];

function readFraction(t: number): number {
  if (t < 0.78) return 0.9 * (1 - (1 - t / 0.78) ** 3);
  if (t < 0.9) return 0.9 + ((t - 0.78) / 0.12) * 0.03;
  return 0.93 + 0.07 * ((t - 0.9) / 0.1) ** 2;
}

export function ExtractionScan({
  snippets,
  totalCount,
  unitLabel,
  subtitle,
  durationMs = 2400,
  embedded = false,
  onEdit,
  onComplete,
}: ExtractionScanProps) {
  const [progress, setProgress] = useState(0);
  const [milestone, setMilestone] = useState<0 | 1 | 2>(0);
  const container = useRef<HTMLElement>(null);
  const rider = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  // Duplicate snippets so the vertical scroll track loops seamlessly.
  const loopItems = useMemo(() => {
    if (!snippets.length) return [];
    const size = Math.max(12, snippets.length);
    return Array.from({ length: size * 2 }, (_, index) => {
      const item = snippets[(index % size) % snippets.length];
      return { ...item, id: `${item.id}-${index}` };
    });
  }, [snippets]);

  // The dashboard mounts every tab. Start the reading sequence when it comes into view.
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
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
    const tracks = Array.from(container.current?.querySelectorAll(".spec-scan-track") ?? [])
      .flatMap(track => track.getAnimations());
    let currentMilestone: 0 | 1 | 2 = 0;

    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / durationMs));
      const frac = t === 1 ? 1 : readFraction(t);
      setProgress(frac);
      const slope = (readFraction(Math.min(t + 0.01, 1)) - frac) / 0.01;
      const rate = t === 1 ? 0 : Math.min(1, (now - start) / 700) * (0.7 + 2.3 * Math.min(1, slope / 3.5));
      tracks.forEach(track => { track.playbackRate = rate; });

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
            const bounds = container.current?.getBoundingClientRect();
            const point = rider.current?.getBoundingClientRect();
            const origin = bounds && point && bounds.width && bounds.height
              ? `${100 * (point.x + point.width / 2 - bounds.x) / bounds.width}% ${point.y + point.height / 2 - bounds.y}px`
              : undefined;
            onCompleteRef.current(origin);
          }
        }, 650);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(finishTimer);
    };
  }, [durationMs, visible]);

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
      ref={container}
      data-extraction-scan=""
      aria-label="Scanning and redacting local transcripts"
      className={
        embedded
          ? "flex min-h-[34rem] w-full flex-col overflow-hidden rounded-3xl bg-gradient-to-b from-[#16272e] to-[#1e343c] text-[#fbf4e7]"
          : "flex min-h-[calc(100dvh-4.5rem)] w-full flex-col overflow-x-clip bg-gradient-to-b from-[#16272e] to-[#1e343c] text-[#fbf4e7]"
      }
    >
      <div className="mx-auto flex w-full max-w-sm flex-col items-center px-6 pt-10">

        <div className="text-center">
          <div className="text-[3.4rem]/none font-semibold tracking-tight tabular-nums text-[#fbf4e7]">
            <span className={milestone === 2 ? "spec-counter-land" : undefined}>
              {count.toLocaleString("en-GB")}
            </span>
          </div>
          <div className="mt-1.5 text-sm text-[color:var(--scan-caption,#c7d6d2)]">
            of {totalCount.toLocaleString("en-GB")} {unitLabel}
          </div>
        </div>

        <div
          role="progressbar"
          aria-label={unitLabel}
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
                backgroundImage: "linear-gradient(90deg, #a6c590, var(--scan-beam, #7ee0b5) 55%, #f7e7b4)",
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

      </div>

      {/* Vertical scrolling faded snippets behind the sweeping #5099f9 scanline */}
      <div
        aria-hidden="true"
        className="mx-auto mt-7 w-full max-w-sm flex-1 px-6 pb-4"
        style={{ minHeight: 0 }}
      >
        <div className="relative h-full w-full">
          {/* Base dim track */}
          <div className="spec-scan-viewport absolute inset-0 opacity-55">
            <div className="spec-scan-track absolute inset-x-0 top-0 flex flex-col gap-2">
              {loopItems.map((item) => (
                <div
                  key={item.id}
                  className={`flex max-w-[80%] flex-col rounded-2xl px-3 py-1.5 ${
                    item.align === "right"
                      ? "self-end rounded-ee-md bg-[var(--scan-feedback,#123338)] text-[#e9f5f2]"
                      : "self-start rounded-es-md bg-[var(--scan-draft,#1c232d)] text-[#e9edef]"
                  }`}
                >
                  <span
                    className="font-mono text-[11px] font-semibold leading-tight"
                    style={{ color: item.accent }}
                  >
                    {item.tag}
                  </span>
                  <span className="mt-0.5 line-clamp-4 text-[13px] leading-snug break-words">{item.body}</span>
                  <span className="mt-1 self-end font-mono text-[10px] leading-none opacity-45">
                    {item.meta}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Magnified illuminated lens track */}
          <div className="spec-scan-lens spec-scan-viewport absolute inset-0 z-10">
            <div className="spec-scan-track absolute inset-x-0 top-0 flex flex-col gap-2">
              {loopItems.map((item) => (
                <div
                  key={`${item.id}-lit`}
                  className={`spec-scan-lit flex max-w-[80%] flex-col rounded-2xl px-3 py-1.5 ${
                    item.align === "right"
                      ? "self-end rounded-ee-md bg-[var(--scan-feedback,#153e44)] text-white"
                      : "self-start rounded-es-md bg-[var(--scan-draft,#202a37)] text-white"
                  }`}
                >
                  <span
                    className="font-mono text-[11px] font-semibold leading-tight"
                    style={{ color: item.accent }}
                  >
                    {item.tag}
                  </span>
                  <span className="mt-0.5 line-clamp-4 text-[13px] leading-snug break-words">{item.body}</span>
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
                  "radial-gradient(ellipse 50% 55% at center, color-mix(in srgb, var(--scan-beam, #7ee0b5) 28%, transparent), transparent 70%)",
                mixBlendMode: "screen",
              }}
            />
            <div
              className="absolute left-1/2 top-1/2 h-[2px] w-[106%] -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                background:
                  "linear-gradient(to right, transparent, var(--scan-beam, #7ee0b5) 22%, var(--scan-beam, #7ee0b5) 78%, transparent)",
                boxShadow: "0 0 12px 1px color-mix(in srgb, var(--scan-beam, #7ee0b5) 50%, transparent)",
              }}
            />
            <div className="absolute left-1/2 top-1/2 size-14 -translate-x-1/2 -translate-y-1/2">
              <div className="spec-rider-sway size-full">
                <div ref={rider} className="spec-rider size-full">
                  <span className="spec-scan-mascot" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <p className="mb-1 text-center text-xs text-[color:var(--scan-caption,#c7d6d2)]">{subtitle}</p>
      <div className="mx-auto flex w-full max-w-sm items-center justify-center gap-4 px-6 pb-6 pt-2">
        <button
          type="button"
          onClick={handleSkip}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white/75 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
        >
          <span>Skip scan</span>
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
        {onEdit && <button type="button" className="cursor-pointer text-xs text-[color:var(--scan-caption,#d2efe0)] underline underline-offset-4" onClick={onEdit}>Edit sources</button>}
      </div>
    </section>
  );
}
