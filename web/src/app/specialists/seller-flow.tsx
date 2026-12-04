"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Lock,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { PresetPicker } from "./preset-picker";
import { ExtractionFindings } from "./extraction-findings";
import { FunnelHeader } from "./funnel-header";
import { ExtractionScan, type ScanSnippet } from "./extraction-scan";
import { BTN_PRIMARY, BTN_SECONDARY, SpecialistBadge } from "./specialist-badge";
import {
  SELLER_PRESETS,
  buildCliCommand,
  countWords,
  runLocalExtractionSimulation,
  type ExtractionResult,
} from "./specialists-data";

interface SellerFlowProps {
  modeToggleSlot: React.ReactNode;
  onSwitchToBuyer: () => void;
  embedded?: boolean;
  ownerHandle?: string;
  sessionCount?: number;
  onContinueToLaunch?: () => void;
}

type SellerStep = "sources" | "scan" | "documents" | "skills" | "review";

export function SellerFlow({
  modeToggleSlot,
  onSwitchToBuyer,
  embedded = false,
  ownerHandle,
  sessionCount,
  onContinueToLaunch,
}: SellerFlowProps) {
  const [activePresetId, setActivePresetId] = useState<string>(SELLER_PRESETS[0].id);
  const [slug, setSlug] = useState(SELLER_PRESETS[0].slug);
  const [title, setTitle] = useState(SELLER_PRESETS[0].title);
  const [badge, setBadge] = useState(SELLER_PRESETS[0].badge);
  const [priceEur, setPriceEur] = useState(SELLER_PRESETS[0].priceEur);
  const [redactTerms, setRedactTerms] = useState(SELLER_PRESETS[0].redactTerms);
  const [beforeDraft, setBeforeDraft] = useState(SELLER_PRESETS[0].beforeDraft);
  const [feedback, setFeedback] = useState(SELLER_PRESETS[0].feedback);
  const [afterDraft, setAfterDraft] = useState(SELLER_PRESETS[0].afterDraft);

  const [step, setStep] = useState<SellerStep>("scan");
  const [extraction, setExtraction] = useState<ExtractionResult>(() => runLocalExtractionSimulation(SELLER_PRESETS[0]));
  const [enabledRuleIds, setEnabledRuleIds] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(extraction.rules.map(rule => [rule.id, true]))
  );
  const [iris, setIris] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);

  const [publishedPreview, setPublishedPreview] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  function openStep(next: SellerStep) {
    setIris(null);
    setStep(next);
    if (embedded) requestAnimationFrame(() => {
      const node = stage.current;
      if (node && node.getBoundingClientRect().top < 70) node.scrollIntoView({ block: "start", behavior: "instant" });
    });
    else window.scrollTo({ top: 0, behavior: "instant" });
  }
  const applyPreset = (presetId: (typeof SELLER_PRESETS)[number]["id"]) => {
    const preset = SELLER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setSlug(preset.slug);
    setTitle(preset.title);
    setBadge(preset.badge);
    setPriceEur(preset.priceEur);
    setRedactTerms(preset.redactTerms);
    setBeforeDraft(preset.beforeDraft);
    setFeedback(preset.feedback);
    setAfterDraft(preset.afterDraft);
    setPublishedPreview(false);
  };

  const cliCommand = useMemo(
    () => buildCliCommand({ slug, title, badge, priceEur, redactTerms }),
    [slug, title, badge, priceEur, redactTerms]
  );

  const sources = useMemo<ScanSnippet[]>(() => [
    { id: "before", tag: "Original draft", body: beforeDraft, meta: "draft_before.md", accent: "#f6d6c2" },
    { id: "notes", tag: "Reviewer feedback", body: feedback, meta: "consultant_notes.md", accent: "#f7e7b4", align: "right" as const },
    { id: "after", tag: "Revised draft", body: afterDraft, meta: "draft_after.md", accent: "#7ee0b5" },
  ].filter(source => source.body.trim()), [beforeDraft, feedback, afterDraft]);

  const scanSnippets = useMemo(() => sources.flatMap(source =>
    source.body.trim().split(/(?<=[.!?])\s+|\n+/, 4)
      .map((body, i) => ({ ...source, id: `${source.id}-${i}`, body: body.trim() }))
  ), [sources]);

  const handleStartExtraction = () => {
    const res = runLocalExtractionSimulation({
      beforeDraft,
      feedback,
      afterDraft,
      redactTerms,
    });
    setExtraction(res);
    const initialMap: Record<string, boolean> = {};
    for (const r of res.rules) initialMap[r.id] = true;
    setEnabledRuleIds(initialMap);
    setPublishedPreview(false);
    openStep("scan");
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      setCopiedCli(false);
    }
  };

  const toggleRule = (id: string) => {
    setEnabledRuleIds((prev) => ({ ...prev, [id]: !prev[id] }));
    setPublishedPreview(false);
  };

  if (step === "scan" || step === "documents" || step === "skills") {
    return (
      <div ref={stage} className="spec-extraction">
        <div className="spec-extraction-tools">{modeToggleSlot}</div>
        <div className={`spec-reveal-stage ${embedded ? "spec-embedded" : ""}`}>
          {(step === "scan" || iris) && <div className="spec-scan-layer" inert={step !== "scan"}>
            <ExtractionScan
              embedded={embedded} snippets={scanSnippets}
              totalCount={sources.reduce((sum, source) => sum + countWords(source.body), 0)}
              unitLabel="words read"
              subtitle={activePresetId ? "Example extraction" : "Local extraction preview"}
              durationMs={20000}
              onEdit={() => openStep("sources")}
              onComplete={origin => { setIris(origin ?? null); setStep("documents"); }}
            />
          </div>}
          {step !== "scan" && <div className={iris ? "spec-iris-in" : undefined}
            style={iris ? { "--spec-origin": iris } as React.CSSProperties : undefined}
            onAnimationEnd={event => { if (event.target === event.currentTarget) setIris(null); }}>
            <ExtractionFindings page={step} sources={sources} rules={extraction.rules}
              example={Boolean(activePresetId)} embedded={embedded}
              onBack={() => openStep(step === "documents" ? "scan" : "documents")}
              onNext={() => openStep(step === "documents" ? "skills" : "review")}
              onEdit={() => openStep("sources")} />
          </div>}
        </div>
      </div>
    );
  }

  const BodyTag = embedded ? "div" : "main";
  const bodyClass = embedded
    ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-4 pb-8 pt-6 sm:px-6"
    : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 pb-20 pt-8 sm:px-6";

  // STEP 3: 1-Page Owner Approval Diff
  if (step === "review") {
    const activeRules = extraction.rules.filter((r) => enabledRuleIds[r.id]);
    const canPublish = !extraction.abstained && activeRules.length > 0;

    return (
      <div ref={stage} className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl spec-flow-panel" : "spec-report"}>
        <FunnelHeader
          step={3}
          totalSteps={3}
          embedded={embedded}
          canGoBack={true}
          onBack={() => {
            openStep("skills");
          }}
          label="3 of 3 — Owner Approval Diff"
        />

        <BodyTag className={bodyClass}>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-secondary px-3 py-1 font-mono text-xs font-medium text-foreground">
                OWNER APPROVAL DIFF
              </span>
              <span className="rounded-full bg-[#f7e7b4] px-3 py-1 text-xs font-semibold text-[#5a4a00]">
                Local preview
              </span>
            </div>
            <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-foreground sm:text-5xl">
              {extraction.headline}
            </h1>
            <p className="text-base leading-relaxed text-muted-foreground text-pretty">
              {extraction.subheadline}
            </p>
          </div>

          <div className="flex flex-col gap-4">
            {/* Peach Local Redaction Receipt Card */}
            <section
              aria-label="Local redaction receipt"
              className="rounded-3xl bg-[#f1e7d8] px-5 py-5 text-[#6b3000]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-base font-semibold">
                  <ShieldCheck className="size-5 shrink-0" aria-hidden="true" />
                  <span>Local Redaction Receipt</span>
                </div>
                <span className="rounded-full bg-[#6b3000]/10 px-3 py-1 font-mono text-xs font-semibold">
                  0 secrets leaked
                </span>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-3 text-center">
                <div className="rounded-2xl bg-white/65 px-3 py-2.5">
                  <div className="text-2xl font-semibold tabular-nums">
                    {extraction.redaction.secrets_scrubbed}
                  </div>
                  <div className="text-xs font-medium opacity-80">secrets scrubbed</div>
                </div>
                <div className="rounded-2xl bg-white/65 px-3 py-2.5">
                  <div className="text-2xl font-semibold tabular-nums">
                    {extraction.redaction.emails_scrubbed}
                  </div>
                  <div className="text-xs font-medium opacity-80">emails masked</div>
                </div>
                <div className="rounded-2xl bg-white/65 px-3 py-2.5">
                  <div className="text-2xl font-semibold tabular-nums">
                    {extraction.redaction.entities_scrubbed}
                  </div>
                  <div className="text-xs font-medium opacity-80">private terms scrubbed</div>
                </div>
              </div>

              <p className="mt-3.5 text-xs leading-relaxed font-medium">
                Raw transcripts stay on disk.{" "}
                {extraction.redaction.scrubbed_terms.length > 0
                  ? `Scrubbed terms (${extraction.redaction.scrubbed_terms.join(", ")}) were replaced before compilation.`
                  : "All local privacy filters passed."}
              </p>
            </section>

            {/* Abstention Path (Butter Yellow) */}
            {extraction.abstained ? (
              <section
                data-abstention-card="true"
                className="rounded-3xl bg-[#f7e7b4] px-5 py-5 text-[#5a4a00]"
              >
                <div className="flex items-center gap-2 text-base font-semibold">
                  <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
                  <span>Abstention Gate Triggered</span>
                </div>
                <p className="mt-3 text-sm leading-relaxed font-medium">
                  {extraction.abstain_reason}
                </p>
                <p className="mt-2 text-xs leading-relaxed opacity-85">
                  DigiShelf blocks publishing when no concrete draft-correction procedure exists so
                  buyers never pay for outcome-only bragging or generic checklists.
                </p>
              </section>
            ) : (
              <>
                {/* Mint Counterexample Gate Passed Card */}
                <section className="rounded-3xl bg-secondary px-5 py-5 text-foreground">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-base font-semibold">
                      <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
                      <span>Counterexample Gate: Passed</span>
                    </div>
                    <span className="rounded-full bg-foreground px-2.5 py-1 font-mono text-xs font-semibold text-secondary">
                      0 false rewrites
                    </span>
                  </div>
                  <ul className="mt-3 flex flex-col gap-1.5 text-sm leading-relaxed">
                    <li>• Positive test: {extraction.counterexample_gate.positive_note}</li>
                    <li>• Counterexample test: {extraction.counterexample_gate.counterexample_note}</li>
                  </ul>
                </section>

                {/* Lavender Extracted Conditional Rule Cards */}
                {extraction.rules.map((rule, idx) => {
                  const enabled = Boolean(enabledRuleIds[rule.id]);
                  return (
                    <section
                      key={rule.id}
                      className={`rounded-3xl px-5 py-5 transition-opacity ${
                        enabled
                          ? "bg-[#ece6d4] text-[#49402c]"
                          : "border border-border bg-secondary text-muted-foreground opacity-70"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-[#49402c] px-2.5 py-0.5 font-mono text-xs font-semibold text-white">
                            {rule.id}
                          </span>
                          <span className="text-sm font-semibold">
                            Skill {idx + 1} · {rule.name}
                          </span>
                        </div>

                        <label className="inline-flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-foreground cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() => toggleRule(rule.id)}
                            className="size-4 accent-primary"
                          />
                          <span>{enabled ? "Approved" : "Excluded"}</span>
                        </label>
                      </div>

                      <dl className="mt-4 grid gap-2.5 text-sm">
                        <div className="rounded-2xl bg-white/60 px-3.5 py-2.5">
                          <dt className="font-mono text-[11px] font-bold uppercase tracking-wide opacity-75">
                            WHEN
                          </dt>
                          <dd className="mt-0.5 leading-snug">{rule.when}</dd>
                        </div>
                        <div className="rounded-2xl bg-white/60 px-3.5 py-2.5">
                          <dt className="font-mono text-[11px] font-bold uppercase tracking-wide opacity-75">
                            INSPECT
                          </dt>
                          <dd className="mt-0.5 leading-snug">{rule.inspect}</dd>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-3">
                          <div className="rounded-2xl bg-white/75 px-3 py-2.5">
                            <dt className="font-mono text-[11px] font-bold uppercase text-primary">
                              IF SUPPORTED
                            </dt>
                            <dd className="mt-0.5 text-xs leading-relaxed">{rule.if_supported}</dd>
                          </div>
                          <div className="rounded-2xl bg-white/75 px-3 py-2.5">
                            <dt className="font-mono text-[11px] font-bold uppercase text-[#813b29]">
                              IF UNSUPPORTED
                            </dt>
                            <dd className="mt-0.5 text-xs leading-relaxed">{rule.if_unsupported}</dd>
                          </div>
                          <div className="rounded-2xl bg-white/75 px-3 py-2.5">
                            <dt className="font-mono text-[11px] font-bold uppercase text-[#5a4a00]">
                              IF AMBIGUOUS
                            </dt>
                            <dd className="mt-0.5 text-xs leading-relaxed">{rule.if_ambiguous}</dd>
                          </div>
                        </div>
                      </dl>

                      {/* Local-Only Source Quote Bubble (Parchment) */}
                      <blockquote className="mt-3.5 rounded-2xl bg-[#efe7dc] px-4 py-3 text-[#111b21]">
                        <span className="block font-mono text-[11px] font-semibold text-muted-foreground">
                          {rule.local_source_label}
                        </span>
                        <p className="mt-1 font-serif text-sm italic leading-relaxed">
                          “{rule.local_quote}”
                        </p>
                      </blockquote>
                    </section>
                  );
                })}
              </>
            )}

            {/* Approval Actions */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={!canPublish}
                onClick={() => setPublishedPreview(true)}
                className={BTN_PRIMARY}
              >
                <Lock className="size-4" aria-hidden="true" />
                <span>Approve &amp; Publish Capsule</span>
              </button>
              <button
                type="button"
                onClick={() => openStep("sources")}
                className={BTN_SECONDARY}
              >
                Back to Local Sources
              </button>
            </div>

            {/* Public Listing Preview proving zero private rules or secrets leak */}
            {publishedPreview && canPublish ? (
              <section
                data-public-listing-preview="true"
                className="rounded-3xl border-2 border-primary bg-card p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1 text-xs font-semibold text-foreground">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    Public Listing Preview (Zero Private Rules Exposed)
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {activeRules.length} private rules sealed server-side
                  </span>
                </div>

                <div className="mt-4 flex items-start gap-3.5">
                  <SpecialistBadge size="md" label={title} />
                  <div className="min-w-0 flex-1">
                    <h2 className="font-serif text-2xl font-medium text-foreground">{title}</h2>
                    {badge ? (
                      <div className="mt-0.5 text-xs font-medium text-primary">{badge}</div>
                    ) : null}
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                      Reviews a draft against buyer evidence using {activeRules.length}{" "}
                      owner-approved procedures. Free grounded diagnostic; €{priceEur} unlocks 5
                      co-authoring runs.
                    </p>
                  </div>
                </div>

                <pre className="mt-4 overflow-x-auto rounded-2xl bg-primary p-4 font-mono text-xs leading-relaxed text-[#e5e5e5]">
                  <code>
                    {JSON.stringify(
                      {
                        slug,
                        title,
                        verified_badge: badge || null,
                        price_cents: Math.round((priceEur || 15) * 100),
                        max_runs_per_order: 5,
                        has_free_diagnostic: true,
                        required_inputs: ["question", "draft", "buyer_evidence", "word_limit"],
                        rules_exposed_publicly: 0,
                        redacted_terms_in_public_metadata: 0,
                      },
                      null,
                      2
                    )}
                  </code>
                </pre>

                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={onSwitchToBuyer}
                    className={BTN_SECONDARY}
                  >
                    <span>Test in Buyer View</span>
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </button>
                  {onContinueToLaunch ? (
                    <button
                      type="button"
                      onClick={onContinueToLaunch}
                      className={BTN_PRIMARY}
                    >
                      <span>Continue to Launch</span>
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        </BodyTag>
      </div>
    );
  }

  // STEP 1: Select Local Sources & Private Terms to Scrub
  return (
    <div ref={stage} className={embedded ? "spec-entry spec-embedded" : "spec-entry"}>
      {embedded && (
        <FunnelHeader
          step={1}
          totalSteps={3}
          embedded={embedded}
          canGoBack={false}
          onBack={() => {}}
          label="1 of 3 — Select Local Sources and Redaction Terms"
        />
      )}
      <BodyTag className="spec-entry-inner">
        {modeToggleSlot}

        <div className="spec-desks">
          <section className="spec-roster">
            <h2 className="spec-heading">Review sources</h2>
            <div className="spec-source-card">
              <div className="spec-source-art" aria-hidden="true" />
              <div className="spec-listing-details">
                <h3 className="spec-listing-title">Start with a review</h3>
                <p className="spec-summary">Use a sample or enter your own before-and-after edits.</p>
                <PresetPicker presets={SELLER_PRESETS} activeId={activePresetId} onSelect={applyPreset} />
              </div>
            </div>
          </section>
          <div className="spec-paper">
            <section>
              <div className="spec-paper-title">
                <h2 className="spec-heading">Create your specialist</h2>
                {!embedded && <span>Step 1 of 3</span>}
              </div>
              {ownerHandle && <p className="spec-help">@{ownerHandle}{typeof sessionCount === "number" && ` · ${sessionCount} uploaded ${sessionCount === 1 ? "session" : "sessions"}`}</p>}
              <p className="spec-help">Your review stays on this device. Choose which rules to share after private details are removed.</p>
            </section>
            {/* Local Source Inputs */}
            <section className="spec-fields">
              <div className="flex flex-col gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="spec-label">
                    Original draft or session excerpt
                  </span>
                  <textarea
                    rows={4}
                    value={beforeDraft}
                    onChange={(e) => {
                      setBeforeDraft(e.target.value);
                      setActivePresetId("");
                    }}
                    className="w-full rounded-2xl border border-input bg-card px-3.5 py-2.5 text-sm leading-relaxed text-foreground focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="spec-label">
                    Reviewer feedback
                  </span>
                  <textarea
                    rows={4}
                    value={feedback}
                    onChange={(e) => {
                      setFeedback(e.target.value);
                      setActivePresetId("");
                    }}
                    className="w-full rounded-2xl border border-input bg-card px-3.5 py-2.5 text-sm leading-relaxed text-foreground focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="spec-label">
                    Revised draft
                  </span>
                  <textarea
                    rows={4}
                    value={afterDraft}
                    onChange={(e) => {
                      setAfterDraft(e.target.value);
                      setActivePresetId("");
                    }}
                    className="w-full rounded-2xl border border-input bg-card px-3.5 py-2.5 text-sm leading-relaxed text-foreground focus:border-primary focus:outline-none"
                  />
                </label>

                <div className="grid gap-4 pt-1 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <span className="spec-label">
                      Private names to remove
                    </span>
                    <input
                      type="text"
                      value={redactTerms}
                      onChange={(e) => setRedactTerms(e.target.value)}
                      placeholder="AquaFade, Pentaform"
                      className="min-h-11 w-full rounded-xl border border-input bg-card px-3.5 py-2 text-sm text-foreground focus:border-primary focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="spec-label">
                      Price (€ · 5 runs included)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={priceEur}
                      onChange={(e) => setPriceEur(Math.max(1, Number(e.target.value) || 15))}
                      className="min-h-11 w-full rounded-xl border border-input bg-card px-3.5 py-2 font-mono text-sm text-foreground focus:border-primary focus:outline-none"
                    />
                  </label>
                </div>
              </div>
            </section>

            {/* Exact Local CLI Command */}
            <section className="spec-fields">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Terminal className="size-4 text-primary" aria-hidden="true" />
                  <span>Run the same extractor from your terminal</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyCli}
                  className="inline-flex items-center gap-1.5 rounded-full border border-input bg-card px-3 py-1 text-xs font-medium text-foreground hover:bg-secondary cursor-pointer"
                >
                  {copiedCli ? (
                    <>
                      <Check className="size-3.5 text-primary" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" aria-hidden="true" />
                      <span>Copy command</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="mt-3 overflow-x-auto rounded-2xl bg-primary p-4 font-mono text-xs leading-relaxed text-[#e5e5e5]">
                <code>{cliCommand}</code>
              </pre>
            </section>

            <div className="spec-footer">
              <button
                type="button"
                disabled={!sources.length}
                onClick={handleStartExtraction}
                className={BTN_PRIMARY}
              >
                <span>Extract rules locally</span>
                <ArrowRight className="size-5" aria-hidden="true" />
              </button>
              <p className="text-xs text-muted-foreground">
                Review the rules before publishing
              </p>
            </div>
          </div>
        </div>
      </BodyTag>
    </div>
  );
}
