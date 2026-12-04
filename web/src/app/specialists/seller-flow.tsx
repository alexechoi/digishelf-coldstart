"use client";

import { useCallback, useMemo, useState } from "react";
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
import { FunnelHeader } from "./funnel-header";
import { ScanStage, type ScanSnippet } from "./scan-stage";
import { BTN_PRIMARY, BTN_SECONDARY, SpecialistBadge } from "./specialist-badge";
import {
  SELLER_PRESETS,
  buildCliCommand,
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

type SellerStep = 1 | 2 | 3;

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

  const [step, setStep] = useState<SellerStep>(1);
  const [extraction, setExtraction] = useState<ExtractionResult | null>(null);
  const [enabledRuleIds, setEnabledRuleIds] = useState<Record<string, boolean>>({});
  const [publishedPreview, setPublishedPreview] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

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

  const scanSnippets = useMemo<ScanSnippet[]>(() => {
    const items: ScanSnippet[] = [];
    if (beforeDraft.trim()) {
      items.push({
        id: "before",
        tag: "local · draft_before.md",
        accent: "#ffb38a",
        body: beforeDraft.trim().slice(0, 150) + (beforeDraft.length > 150 ? "…" : ""),
        meta: "scrubbing secrets",
        align: "left",
      });
    }
    if (feedback.trim()) {
      items.push({
        id: "feedback",
        tag: "local · consultant_notes.md",
        accent: "#dfd6f5",
        body: feedback.trim().slice(0, 150) + (feedback.length > 150 ? "…" : ""),
        meta: "extracting WHEN/INSPECT",
        align: "right",
      });
    }
    if (afterDraft.trim()) {
      items.push({
        id: "after",
        tag: "local · draft_after.md",
        accent: "#7ee0b5",
        body: afterDraft.trim().slice(0, 150) + (afterDraft.length > 150 ? "…" : ""),
        meta: "diff verification",
        align: "left",
      });
    }
    const terms = redactTerms
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    terms.forEach((term, idx) => {
      items.push({
        id: `redact-${idx}`,
        tag: "local redaction filter",
        accent: "#ffc3d1",
        body: `Scrubbing private entity "${term}" → [PRIVATE_ENTITY] before rule compilation`,
        meta: "on-device only",
        align: "right",
      });
    });
    return items;
  }, [beforeDraft, feedback, afterDraft, redactTerms]);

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
    setStep(2);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  };

  const handleScanComplete = useCallback(() => {
    setStep(3);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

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

  // STEP 2: Dark Local Scanning & Redaction Stage
  if (step === 2 && extraction) {
    return (
      <ScanStage
        variant="extract"
        embedded={embedded}
        snippets={scanSnippets}
        totalCount={Math.max(12, extraction.redaction.lines_scanned * 8)}
        unitLabel="local spans scanned & scrubbed"
        subtitle={
          ownerHandle
            ? `100% local redaction for @${ownerHandle} · raw files never leave your machine`
            : "100% local redaction · raw files never leave your machine"
        }
        telemetryPills={[
          ...(sessionCount ? [`${sessionCount} uploaded ${sessionCount === 1 ? "session" : "sessions"}`] : []),
          `${extraction.redaction.secrets_scrubbed} secrets scrubbed`,
          `${extraction.redaction.emails_scrubbed} emails masked`,
          `${extraction.redaction.entities_scrubbed} entity mentions scrubbed`,
        ]}
        durationMs={2250}
        onComplete={handleScanComplete}
      />
    );
  }

  const BodyTag = embedded ? "div" : "main";
  const bodyClass = embedded
    ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-4 pb-8 pt-6 sm:px-6"
    : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 pb-20 pt-8 sm:px-6";

  // STEP 3: 1-Page Owner Approval Diff
  if (step === 3 && extraction) {
    const activeRules = extraction.rules.filter((r) => enabledRuleIds[r.id]);
    const canPublish = !extraction.abstained && activeRules.length > 0;

    return (
      <div className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.45),0_9px_28px_rgba(53,87,74,0.08)]" : "flex flex-1 flex-col bg-[#dce5eb]"}>
        <FunnelHeader
          step={3}
          totalSteps={3}
          embedded={embedded}
          canGoBack={true}
          onBack={() => {
            setStep(1);
            if (!embedded && typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
          }}
          label="3 of 3 — Owner Approval Diff"
        />

        <BodyTag className={bodyClass}>
          <div className="spec-rise flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#e6efdf] px-3 py-1 font-mono text-xs font-medium text-[#223b34]">
                OWNER APPROVAL DIFF
              </span>
              <span className="rounded-full bg-[#f7e7b4] px-3 py-1 text-xs font-semibold text-[#5a4a00]">
                Local preview
              </span>
            </div>
            <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-[#223b34] sm:text-5xl">
              {extraction.headline}
            </h1>
            <p className="text-base leading-relaxed text-[#45605a] text-pretty">
              {extraction.subheadline}
            </p>
          </div>

          <div className="spec-stagger flex flex-col gap-4">
            {/* Peach Local Redaction Receipt Card */}
            <section
              aria-label="Local redaction receipt"
              className="rounded-3xl bg-[#f6d6c2] px-5 py-5 text-[#6b3000]"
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
                <section className="rounded-3xl bg-[#d2efe0] px-5 py-5 text-[#17343d]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-base font-semibold">
                      <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
                      <span>Counterexample Gate: Passed</span>
                    </div>
                    <span className="rounded-full bg-[#17343d] px-2.5 py-1 font-mono text-xs font-semibold text-[#d2efe0]">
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
                          ? "bg-[#dfd6f5] text-[#2e1065]"
                          : "border border-[rgba(52,94,78,0.2)] bg-[#e6efdf] text-[#3a554e] opacity-70"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-[#2e1065] px-2.5 py-0.5 font-mono text-xs font-semibold text-white">
                            {rule.id}
                          </span>
                          <span className="text-sm font-semibold">
                            Conditional Rule #{idx + 1}
                          </span>
                        </div>

                        <label className="inline-flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-[#223b34] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() => toggleRule(rule.id)}
                            className="size-4 accent-[#245c4b]"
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
                            <dt className="font-mono text-[11px] font-bold uppercase text-[#007956]">
                              IF SUPPORTED
                            </dt>
                            <dd className="mt-0.5 text-xs leading-relaxed">{rule.if_supported}</dd>
                          </div>
                          <div className="rounded-2xl bg-white/75 px-3 py-2.5">
                            <dt className="font-mono text-[11px] font-bold uppercase text-[#9a0a3a]">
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
                        <span className="block font-mono text-[11px] font-semibold text-[#3a554e]">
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
                onClick={() => setStep(1)}
                className={BTN_SECONDARY}
              >
                Back to Local Sources
              </button>
            </div>

            {/* Public Listing Preview proving zero private rules or secrets leak */}
            {publishedPreview && canPublish ? (
              <section
                data-public-listing-preview="true"
                className="spec-rise rounded-3xl border-2 border-[#245c4b] bg-[#fcfcf2] p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#d2efe0] px-3 py-1 text-xs font-semibold text-[#17343d]">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    Public Listing Preview (Zero Private Rules Exposed)
                  </span>
                  <span className="font-mono text-xs text-[#45605a]">
                    {activeRules.length} private rules sealed server-side
                  </span>
                </div>

                <div className="mt-4 flex items-start gap-3.5">
                  <SpecialistBadge size="md" ring="blue" label={title} />
                  <div className="min-w-0 flex-1">
                    <h2 className="font-serif text-2xl font-medium text-[#223b34]">{title}</h2>
                    {badge ? (
                      <div className="mt-0.5 text-xs font-medium text-[#245c4b]">{badge}</div>
                    ) : null}
                    <p className="mt-2 text-sm leading-relaxed text-[#3a554e]">
                      Reviews a draft against buyer evidence using {activeRules.length}{" "}
                      owner-approved procedures. Free grounded diagnostic; €{priceEur} unlocks 5
                      co-authoring runs.
                    </p>
                  </div>
                </div>

                <pre className="mt-4 overflow-x-auto rounded-2xl bg-[#1b3036] p-4 font-mono text-xs leading-relaxed text-[#e5e5e5]">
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
    <div className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.45),0_9px_28px_rgba(53,87,74,0.08)]" : "flex flex-1 flex-col bg-[#dce5eb]"}>
      <FunnelHeader
        step={1}
        totalSteps={3}
        embedded={embedded}
        canGoBack={false}
        onBack={() => {}}
        label="1 of 3 — Select Local Sources and Redaction Terms"
      />

      <BodyTag className={embedded ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 pb-8 pt-6 sm:px-6" : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 pb-20 pt-7 sm:px-6"}>
        {modeToggleSlot}

        <div className="spec-rise flex flex-col gap-2.5">
          {ownerHandle ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#1b3036] px-3 py-1 font-mono text-xs font-semibold text-[#fbf4e7]">
                @{ownerHandle}
              </span>
              {typeof sessionCount === "number" ? (
                <span className="rounded-full bg-[#d2efe0] px-3 py-1 font-mono text-xs font-semibold text-[#17343d] tabular-nums">
                  {sessionCount} {sessionCount === 1 ? "session" : "sessions"} uploaded
                </span>
              ) : null}
            </div>
          ) : null}
          <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-[#223b34] sm:text-5xl">
            Extract a specialist locally from real corrections.
          </h1>
          <p className="text-base leading-relaxed text-[#45605a] text-pretty">
            Compile reusable conditional rules from your own before/after reviews. Secrets, emails,
            and client names are scrubbed on your device before anything is approved.
          </p>
        </div>

        {/* Privacy Banner */}
        <div className="rounded-3xl bg-[#f6d6c2] px-5 py-4 text-[#6b3000]">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-medium leading-relaxed">
              Raw transcripts stay on your machine. Only generalized conditional rules are published.
            </p>
          </div>
        </div>

        <div className="spec-stagger flex flex-col gap-5">
          {/* 1-click Presets */}
          <section className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#223b34]">1. Load a Local Source Preset</h2>
              <span className="text-xs text-[#45605a]">Includes abstention test</span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {SELLER_PRESETS.map((preset) => {
                const active = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset.id)}
                    className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-[#245c4b] bg-[#1b3036] text-white"
                        : "border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] text-[#223b34] hover:border-[#56806c]"
                    }`}
                  >
                    <div className="text-xs font-semibold">{preset.label}</div>
                    <div
                      className={`mt-1 text-xs leading-snug ${
                        active ? "text-white/75" : "text-[#45605a]"
                      }`}
                    >
                      {preset.shortDesc}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Local Source Inputs */}
          <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#fcfcf2] p-5 sm:p-6">
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                  Before Draft (or Session Excerpt)
                </span>
                <textarea
                  rows={4}
                  value={beforeDraft}
                  onChange={(e) => {
                    setBeforeDraft(e.target.value);
                    setActivePresetId("");
                  }}
                  className="w-full rounded-2xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2.5 text-sm leading-relaxed text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                  Consultant Feedback / Objection
                </span>
                <textarea
                  rows={4}
                  value={feedback}
                  onChange={(e) => {
                    setFeedback(e.target.value);
                    setActivePresetId("");
                  }}
                  className="w-full rounded-2xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2.5 text-sm leading-relaxed text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                  After Draft (Revised Section)
                </span>
                <textarea
                  rows={4}
                  value={afterDraft}
                  onChange={(e) => {
                    setAfterDraft(e.target.value);
                    setActivePresetId("");
                  }}
                  className="w-full rounded-2xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2.5 text-sm leading-relaxed text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                />
              </label>

              <div className="grid gap-4 pt-1 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                    Private Entities to Scrub
                  </span>
                  <input
                    type="text"
                    value={redactTerms}
                    onChange={(e) => setRedactTerms(e.target.value)}
                    placeholder="AquaFade, Pentaform"
                    className="min-h-11 w-full rounded-xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2 text-sm text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                    Price (€ · 5 runs included)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={priceEur}
                    onChange={(e) => setPriceEur(Math.max(1, Number(e.target.value) || 15))}
                    className="min-h-11 w-full rounded-xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2 font-mono text-sm text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                  />
                </label>
              </div>
            </div>
          </section>

          {/* Exact Local CLI Command */}
          <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#223b34]">
                <Terminal className="size-4 text-[#245c4b]" aria-hidden="true" />
                <span>Run the same extractor from your terminal</span>
              </div>
              <button
                type="button"
                onClick={handleCopyCli}
                className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3 py-1 text-xs font-medium text-[#223b34] hover:bg-[#e6efdf] cursor-pointer"
              >
                {copiedCli ? (
                  <>
                    <Check className="size-3.5 text-[#245c4b]" aria-hidden="true" />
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
            <pre className="mt-3 overflow-x-auto rounded-2xl bg-[#1b3036] p-4 font-mono text-xs leading-relaxed text-[#e5e5e5]">
              <code>{cliCommand}</code>
            </pre>
          </section>

          {/* Primary 3D CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <button
              type="button"
              disabled={!beforeDraft.trim() && !feedback.trim()}
              onClick={handleStartExtraction}
              className={BTN_PRIMARY}
            >
              <span>Scan &amp; Extract Locally</span>
              <ArrowRight className="size-5" aria-hidden="true" />
            </button>
            <p className="text-xs text-[#45605a]">
              Preview 1-page owner diff before anything is published
            </p>
          </div>
        </div>
      </BodyTag>
    </div>
  );
}
