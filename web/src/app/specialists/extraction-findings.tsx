"use client";

import { useEffect, useRef } from "react";
import { ArrowRight } from "lucide-react";
import { FunnelHeader } from "./funnel-header";
import { BTN_PRIMARY } from "./specialist-badge";
import { countWords, type ConditionalRule } from "./specialists-data";
import type { ScanSnippet } from "./extraction-scan";

const INKS = ["#245c4b", "#af643f", "#718568"];

function Count({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1400);
      node.textContent = Math.round(value * (1 - (1 - t) ** 3)).toLocaleString();
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <><span ref={ref} aria-hidden="true">{value.toLocaleString()}</span><span className="sr-only">{value}</span></>;
}

function SourceChart({ sources }: { sources: ScanSnippet[] }) {
  const chart = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animations = Array.from(chart.current?.querySelectorAll("circle") ?? []).map(circle =>
      circle.animate([{ strokeDasharray: "0 100" }, { strokeDasharray: circle.getAttribute("stroke-dasharray")! }],
        { duration: 1100, easing: "ease-out" })
    );
    return () => animations.forEach(animation => animation.cancel());
  }, [sources]);

  const sizes = sources.map(source => countWords(source.body));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const shares = sizes.map(size => total ? size / total * 100 : 0);
  return (
    <section className="spec-finding spec-finding-sage">
      <h3>Words by document</h3>
      <div className="spec-source-chart">
        <svg ref={chart} viewBox="0 0 120 120" aria-hidden="true">
          {shares.map((share, index) => {
            const start = shares.slice(0, index).reduce((sum, part) => sum + part, 0);
            return <circle key={sources[index].id} cx="60" cy="60" r="44" pathLength="100" fill="none"
              stroke={INKS[index]} strokeWidth="19" strokeDasharray={`${share} ${100 - share}`}
              strokeDashoffset={-start} transform="rotate(-90 60 60)" />;
          })}
        </svg>
        <ul>{sources.map((source, i) => <li key={source.id}>
          <i style={{ background: INKS[i] }} /> <span>{source.tag}</span><strong>{sizes[i]}</strong>
        </li>)}</ul>
      </div>
    </section>
  );
}

interface FindingsProps {
  page: "documents" | "skills";
  sources: ScanSnippet[];
  rules: ConditionalRule[];
  example: boolean;
  embedded: boolean;
  onBack: () => void;
  onNext: () => void;
  onEdit: () => void;
}

export function ExtractionFindings({ page, sources, rules, example, embedded, onBack, onNext, onEdit }: FindingsProps) {
  const documents = page === "documents";
  return (
    <section className={`spec-findings ${embedded ? "spec-embedded" : ""}`}>
      <FunnelHeader step={documents ? 1 : 2} totalSteps={3} canGoBack onBack={onBack} embedded={embedded} />
      <div key={page} className="spec-findings-body spec-rise">
        <header>
          <p>{example ? "Example extraction" : "Local extraction preview"}</p>
          <h2>{documents ? "Documents identified." : "Skills isolated."}</h2>
        </header>
        {documents ? <div className="spec-finding-grid spec-stagger">
          <SourceChart sources={sources} />
          <div className="spec-finding-pair">
            <section className="spec-finding spec-finding-peach">
              <h3>Documents identified</h3><b><Count value={sources.length} /></b>
            </section>
            <section className="spec-finding spec-finding-mint">
              <h3>Skills isolated</h3><b><Count value={rules.length} /></b>
            </section>
          </div>
        </div> : <div className="spec-finding-grid spec-stagger">
          <section className="spec-finding spec-finding-mint">
            <h3>{rules.length ? "What the reviewer caught" : "No correction to learn from"}</h3>
            {rules.length ? <ol>{rules.map((rule, i) =>
              <li key={rule.id}><small>#{i + 1}</small>{rule.name}</li>
            )}</ol> : <p>Add a draft, the feedback it received, and the revision that followed.</p>}
          </section>
          {rules.map(rule => <details className="spec-finding spec-finding-butter" key={rule.id}>
            <summary>{rule.local_source_label.split(" · ")[0]}<small>Read source excerpt</small></summary>
            <blockquote>{rule.local_quote || "No excerpt supplied."}</blockquote>
            <cite>{rule.local_source_label}</cite>
          </details>)}
        </div>}
        <div className="spec-findings-actions">
          <button type="button" className={BTN_PRIMARY} onClick={onNext}>
            {documents ? "Continue" : "Review extraction"}<ArrowRight size={20} aria-hidden="true" />
          </button>
          <button type="button" onClick={onEdit} className="spec-edit-sources">Edit sources</button>
        </div>
      </div>
    </section>
  );
}
