"use client";

import { useCallback, useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Copy,
  FileWarning,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { FunnelHeader } from "./funnel-header";
import { ScanStage, type ScanSnippet } from "./scan-stage";
import { BTN_PRIMARY, BTN_SECONDARY, SpecialistBadge } from "./specialist-badge";
import {
  BUYER_PRESETS,
  FOLLOW_UP_CHIP,
  buildMcpSnippet,
  countWords,
  formatEur,
  runDemoDiagnostic,
  runDemoRevision,
  type DiagnosticResult,
  type EvidenceItem,
  type RevisionResult,
  type SpecialistCapsuleMeta,
} from "./specialists-data";
import { ThinkingStage } from "./thinking-stage";

interface BuyerFlowProps {
  specialists: SpecialistCapsuleMeta[];
  liveLoading: boolean;
  modeToggleSlot: React.ReactNode;
  embedded?: boolean;
}

type BuyerStep = 1 | 2 | 3 | "thinking" | 4;

export function BuyerFlow({ specialists, liveLoading, modeToggleSlot, embedded = false }: BuyerFlowProps) {
  const [selectedId, setSelectedId] = useState<string>(specialists[0]?.listing_id ?? "");
  const selectedSpecialist = useMemo(
    () => specialists.find((s) => s.listing_id === selectedId) ?? specialists[0],
    [specialists, selectedId]
  );

  const [activePresetId, setActivePresetId] = useState<string>(BUYER_PRESETS[0].id);
  const [question, setQuestion] = useState<string>(BUYER_PRESETS[0].question);
  const [wordLimit, setWordLimit] = useState<number>(BUYER_PRESETS[0].wordLimit);
  const [draft, setDraft] = useState<string>(BUYER_PRESETS[0].draft);
  const [evidence, setEvidence] = useState<EvidenceItem[]>(BUYER_PRESETS[0].evidence);

  const [step, setStep] = useState<BuyerStep>(1);
  const [diagnostic, setDiagnostic] = useState<DiagnosticResult | null>(null);
  const [revision, setRevision] = useState<RevisionResult | null>(null);
  const [inspectedEvidenceId, setInspectedEvidenceId] = useState<string | null>(null);

  const [followUpText, setFollowUpText] = useState<string>("");
  const [applyingFollowUp, setApplyingFollowUp] = useState(false);
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);

  const draftWords = countWords(draft);
  const overLimit = draftWords > wordLimit;

  const applyPreset = (presetId: (typeof BUYER_PRESETS)[number]["id"]) => {
    const preset = BUYER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setQuestion(preset.question);
    setWordLimit(preset.wordLimit);
    setDraft(preset.draft);
    setEvidence(preset.evidence.map((e) => ({ ...e })));
    setInspectedEvidenceId(null);
    setFollowUpText("");
  };

  const addEvidenceItem = () => {
    const nextIdx = evidence.length + 1;
    let id = `ev-${nextIdx}`;
    const existing = new Set(evidence.map((e) => e.id));
    let n = nextIdx;
    while (existing.has(id)) {
      n += 1;
      id = `ev-${n}`;
    }
    setEvidence((prev) => [...prev, { id, text: "" }]);
  };

  const updateEvidenceText = (id: string, text: string) => {
    setEvidence((prev) => prev.map((item) => (item.id === id ? { ...item, text } : item)));
  };

  const removeEvidenceItem = (id: string) => {
    setEvidence((prev) => prev.filter((item) => item.id !== id));
  };

  const scanSnippets = useMemo<ScanSnippet[]>(() => {
    const sentences = draft
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const items: ScanSnippet[] = [];
    sentences.forEach((sentence, idx) => {
      items.push({
        id: `d-${idx}`,
        tag: `draft · sentence ${idx + 1}`,
        accent: "#93c5fd",
        body: sentence.slice(0, 150) + (sentence.length > 150 ? "…" : ""),
        meta: `${countWords(sentence)} words`,
        align: "left",
      });
    });
    evidence
      .filter((e) => e.text.trim())
      .forEach((ev) => {
        items.push({
          id: `e-${ev.id}`,
          tag: `evidence · ${ev.id}`,
          accent: "#7ee0b5",
          body: ev.text.slice(0, 150) + (ev.text.length > 150 ? "…" : ""),
          meta: "buyer source",
          align: "right",
        });
      });
    return items.length
      ? items
      : [
          {
            id: "empty-1",
            tag: "draft",
            accent: "#93c5fd",
            body: "Evaluating draft claims against specialist rubric…",
            meta: "ready",
            align: "left",
          },
        ];
  }, [draft, evidence]);

  const handleStartDiagnostic = () => {
    if (!draft.trim()) return;
    const cleanEvidence = evidence.filter((e) => e.text.trim().length > 0);
    const result = runDemoDiagnostic(draft, cleanEvidence, wordLimit, selectedSpecialist);
    setDiagnostic(result);
    setRevision(null);
    setInspectedEvidenceId(null);
    setFollowUpText("");
    setStep(2);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  };

  const handleScanComplete = useCallback(() => {
    setStep(3);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const handleUnlockCoAuthoring = () => {
    if (!diagnostic) return;
    const cleanEvidence = evidence.filter((e) => e.text.trim().length > 0);
    const rev = runDemoRevision(
      draft,
      cleanEvidence,
      wordLimit,
      diagnostic,
      1,
      selectedSpecialist.max_runs_per_order
    );
    setRevision(rev);
    setStep("thinking");
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  };

  const handleThinkingComplete = useCallback(() => {
    setStep(4);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const handleApplyFollowUp = () => {
    if (!diagnostic || !revision || !followUpText.trim()) return;
    if (revision.run_number >= revision.max_runs) return;
    setApplyingFollowUp(true);
    const nextRun = revision.run_number + 1;
    const cleanEvidence = evidence.filter((e) => e.text.trim().length > 0);
    window.setTimeout(() => {
      const updated = runDemoRevision(
        draft,
        cleanEvidence,
        wordLimit,
        diagnostic,
        nextRun,
        revision.max_runs,
        followUpText.trim()
      );
      setRevision(updated);
      setApplyingFollowUp(false);
    }, 320);
  };

  const handleCopyAnswer = async () => {
    if (!revision) return;
    try {
      await navigator.clipboard.writeText(revision.revised_draft);
      setCopiedAnswer(true);
      window.setTimeout(() => setCopiedAnswer(false), 1800);
    } catch {
      setCopiedAnswer(false);
    }
  };

  const handleCopyMcp = async () => {
    try {
      await navigator.clipboard.writeText(buildMcpSnippet(selectedSpecialist));
      setCopiedMcp(true);
      window.setTimeout(() => setCopiedMcp(false), 1800);
    } catch {
      setCopiedMcp(false);
    }
  };

  const handleBack = () => {
    if (step === 3) setStep(1);
    else if (step === 4) setStep(3);
    else if (step === 2 || step === "thinking") setStep(1);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
  };

  // STEP 2: Full-bleed dark transcript-scanning stage
  if (step === 2) {
    const cleanEvidenceCount = evidence.filter((e) => e.text.trim().length > 0).length;
    return (
      <ScanStage
        variant="buyer"
        embedded={embedded}
        snippets={scanSnippets}
        totalCount={Math.max(12, draftWords)}
        unitLabel={`words & ${cleanEvidenceCount} evidence items scanned`}
        subtitle="Black-box specialist · zero draft retention"
        telemetryPills={[
          selectedSpecialist.slug,
          `${cleanEvidenceCount} evidence refs`,
          `${wordLimit}-word cap`,
        ]}
        durationMs={2350}
        onComplete={handleScanComplete}
      />
    );
  }

  // INTERSTITIAL BEFORE STEP 4: Shimmer "Specialist Thinking"
  if (step === "thinking") {
    return (
      <div className={embedded ? "overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85" : undefined}>
        <FunnelHeader
          step={4}
          totalSteps={4}
          embedded={embedded}
          canGoBack={true}
          onBack={handleBack}
          label="4 of 4 — Compiling co-authored revision"
        />
        <ThinkingStage
          embedded={embedded}
          messages={[
            "Auditing draft against verified rubric…",
            "Grounding every revision strictly in your evidence…",
          ]}
          detail="Seller's private rules stay server-side. Zero invented metrics."
          durationMs={1200}
          onComplete={handleThinkingComplete}
        />
      </div>
    );
  }

  const BodyTag = embedded ? "div" : "main";

  // STEP 3: Free Diagnostic Teardown Report
  if (step === 3 && diagnostic) {
    const isClean = diagnostic.findings.length === 0;
    const inspectedEvidence = evidence.find((e) => e.id === inspectedEvidenceId) ?? null;

    return (
      <div className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.45),0_9px_28px_rgba(53,87,74,0.08)]" : "flex flex-1 flex-col bg-[#dce5eb]"}>
        <FunnelHeader
          step={3}
          totalSteps={4}
          embedded={embedded}
          canGoBack={true}
          onBack={handleBack}
          label="3 of 4 — Free Diagnostic Teardown"
        />
        <BodyTag className={embedded ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-4 pb-10 pt-6 sm:px-6" : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 pb-16 pt-8 sm:px-6"}>
          <div className="spec-rise flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#e6efdf] px-3 py-1 font-mono text-xs font-medium text-[#223b34]">
                FREE DIAGNOSTIC
              </span>
              {diagnostic.is_demo_simulation ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f7e7b4] px-3 py-1 text-xs font-semibold text-[#5a4a00]">
                  Demo simulation
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(52,94,78,0.2)] bg-[#fcfcf2] px-3 py-1 font-mono text-xs text-[#45605a] tabular-nums">
                {diagnostic.word_count} / {diagnostic.word_limit} words
              </span>
            </div>

            <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-[#223b34] sm:text-5xl">
              {diagnostic.headline}
            </h1>
            <p className="text-base leading-relaxed text-[#45605a] text-pretty">
              {diagnostic.subheadline}
            </p>
          </div>

          <div className="spec-stagger flex flex-col gap-4">
            {/* Midnight Navy Score Hero Card */}
            <section
              aria-label="Diagnostic score summary"
              className="overflow-hidden rounded-3xl bg-[#1b3036] px-5 py-6 text-[#fbf4e7] sm:px-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <SpecialistBadge size="sm" ring="white" label={selectedSpecialist.title} />
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {selectedSpecialist.title}
                    </div>
                    {selectedSpecialist.verified_badge ? (
                      <div className="text-xs text-[#fbf4e7]/75">
                        {selectedSpecialist.verified_badge}
                      </div>
                    ) : null}
                  </div>
                </div>
                <span className="rounded-full bg-white/10 px-3 py-1 font-mono text-xs text-[#fbf4e7] tabular-nums">
                  {isClean ? "0 fatal flaws" : `${diagnostic.findings.length} grounded findings`}
                </span>
              </div>

              <div className="mt-6 grid grid-cols-2 gap-4 sm:gap-6">
                <div>
                  <div className="text-xs font-medium uppercase tracking-wider text-[#fbf4e7]/65">
                    Current draft score
                  </div>
                  <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
                    <span className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
                      {diagnostic.score}
                    </span>
                    <span className="text-base text-[#fbf4e7]/65">/ {diagnostic.max_score}</span>
                  </div>
                  <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="spec-bar-grow h-full rounded-full"
                      style={{
                        width: `${diagnostic.score}%`,
                        backgroundColor: isClean ? "#7ee0b5" : "#ff9a3c",
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium uppercase tracking-wider text-[#fbf4e7]/65">
                    Projected with specialist
                  </div>
                  <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
                    <span className="text-4xl font-semibold tracking-tight text-[#d2efe0] sm:text-5xl">
                      {diagnostic.projected_score}
                    </span>
                    <span className="text-base text-[#fbf4e7]/65">/ {diagnostic.max_score}</span>
                  </div>
                  <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="spec-bar-grow h-full rounded-full bg-[#d2efe0]"
                      style={{ width: `${diagnostic.projected_score}%` }}
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Counterexample Mint Verified Card (when 0 flaws!) */}
            {diagnostic.preserved_claims.map((claim, idx) => (
              <section
                key={idx}
                className="rounded-3xl bg-[#d2efe0] px-5 py-5 text-[#17343d]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 text-base font-semibold">
                    <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
                    <span>Verified Claim Preserved</span>
                  </div>
                  <span className="rounded-full bg-[#17343d]/10 px-2.5 py-1 font-mono text-xs font-semibold">
                    Counterexample Gate: 0 false rewrites
                  </span>
                </div>

                <blockquote className="mt-3.5 rounded-2xl bg-[#efe7dc] px-4 py-3 text-sm leading-relaxed text-[#111b21]">
                  <span className="block font-mono text-[11px] uppercase tracking-wide text-[#3a554e]">
                    Verbatim draft quote
                  </span>
                  <p className="mt-1 font-serif text-base italic">“{claim.draft_quote}”</p>
                </blockquote>

                <p className="mt-3.5 text-sm leading-relaxed font-medium">{claim.note}</p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold opacity-75">Matched evidence:</span>
                  {claim.buyer_evidence_ids.map((evId) => (
                    <button
                      key={evId}
                      type="button"
                      onClick={() =>
                        setInspectedEvidenceId((cur) => (cur === evId ? null : evId))
                      }
                      className={`rounded-full px-2.5 py-1 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                        inspectedEvidenceId === evId
                          ? "bg-[#17343d] text-white"
                          : "bg-white/75 text-[#17343d] hover:bg-white"
                      }`}
                    >
                      {evId}
                    </button>
                  ))}
                </div>
              </section>
            ))}

            {/* Rose Pink Fatal Flaw Cards */}
            {diagnostic.findings.map((finding, idx) => (
              <section
                key={`${finding.criterion_id}-${idx}`}
                className="rounded-3xl bg-[#f5cdd4] px-5 py-5 text-[#9a0a3a]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 text-base font-semibold">
                    <FileWarning className="size-5 shrink-0" aria-hidden="true" />
                    <span>
                      {finding.action === "ask_buyer"
                        ? "Clarification Needed"
                        : `Fatal Assessor Flaw #${idx + 1}`}
                    </span>
                  </div>
                  <span className="rounded-full bg-[#9a0a3a]/10 px-2.5 py-1 font-mono text-xs font-semibold">
                    {finding.criterion_id}
                  </span>
                </div>

                {/* Parchment Verbatim Draft Quote Bubble */}
                <blockquote className="mt-3.5 rounded-2xl bg-[#efe7dc] px-4 py-3 text-[#111b21]">
                  <span className="block font-mono text-[11px] uppercase tracking-wide text-[#3a554e]">
                    Verbatim quote from your draft
                  </span>
                  <p className="mt-1 font-serif text-base italic leading-relaxed">
                    “{finding.draft_quote}”
                  </p>
                </blockquote>

                <p className="mt-3.5 text-sm leading-relaxed font-semibold">{finding.problem}</p>
                <p className="mt-2 text-sm leading-relaxed opacity-90">
                  <span className="font-semibold">Fix direction:</span> {finding.instruction}
                </p>

                {finding.buyer_evidence_ids.length > 0 ? (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold opacity-80">
                      Grounded against (click to inspect):
                    </span>
                    {finding.buyer_evidence_ids.map((evId) => (
                      <button
                        key={evId}
                        type="button"
                        onClick={() =>
                          setInspectedEvidenceId((cur) => (cur === evId ? null : evId))
                        }
                        className={`rounded-full px-2.5 py-1 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                          inspectedEvidenceId === evId
                            ? "bg-[#9a0a3a] text-white"
                            : "bg-white/80 text-[#9a0a3a] hover:bg-white"
                        }`}
                      >
                        {evId}
                      </button>
                    ))}
                  </div>
                ) : null}
              </section>
            ))}

            {/* Inline clicked evidence inspector */}
            {inspectedEvidence ? (
              <div className="rounded-2xl border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-4 py-3.5 text-sm text-[#223b34]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-[#245c4b]">
                    Inspected Buyer Evidence · {inspectedEvidence.id}
                  </span>
                  <button
                    type="button"
                    onClick={() => setInspectedEvidenceId(null)}
                    className="text-xs text-[#45605a] underline cursor-pointer"
                  >
                    Close
                  </button>
                </div>
                <p className="mt-1.5 leading-relaxed">{inspectedEvidence.text}</p>
              </div>
            ) : null}

            {/* Locked Co-Authoring & Privacy Guarantee Box */}
            <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-5 py-5">
              <div className="flex items-start gap-3.5">
                <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[#245c4b] text-white">
                  <Lock className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-[#223b34]">
                      Unlock full co-authoring &amp; follow-up revisions
                    </h2>
                    <span className="rounded-full bg-[#f7e7b4] px-2.5 py-0.5 font-mono text-xs font-semibold text-[#5a4a00]">
                      {formatEur(selectedSpecialist.price_cents)} ·{" "}
                      {selectedSpecialist.max_runs_per_order} runs included
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#3a554e]">
                    Seller&apos;s private rules stay server-side. Your draft &amp; notes are never
                    stored or shared with the seller. Every number in the rewrite is mechanically
                    verified against your supplied evidence.
                  </p>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleUnlockCoAuthoring}
                  className={BTN_PRIMARY}
                >
                  <Sparkles className="size-4" aria-hidden="true" />
                  <span>
                    Unlock Co-Authoring Loop ({formatEur(selectedSpecialist.price_cents)} ·{" "}
                    {selectedSpecialist.max_runs_per_order} runs)
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className={BTN_SECONDARY}
                >
                  Edit draft &amp; evidence
                </button>
              </div>
            </section>
          </div>
        </BodyTag>
      </div>
    );
  }

  // STEP 4: Paid Co-Authoring Editorial Report + Follow-Up Revision
  if (step === 4 && revision && diagnostic) {
    const scoreDelta = revision.score_after - revision.score_before;
    const runsLeft = Math.max(0, revision.max_runs - revision.run_number);

    return (
      <div className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.45),0_9px_28px_rgba(53,87,74,0.08)]" : "flex flex-1 flex-col bg-[#dce5eb]"}>
        <FunnelHeader
          step={4}
          totalSteps={4}
          embedded={embedded}
          canGoBack={true}
          onBack={handleBack}
          label="4 of 4 — Co-Authored Editorial Report"
        />

        <BodyTag className={embedded ? "mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pb-10 pt-6 sm:px-6" : "mx-auto flex w-full max-w-3xl flex-1 flex-col px-5 pb-20 pt-10 sm:px-8 sm:pt-12"}>
          <div className="spec-rise mx-auto flex w-full max-w-prose flex-col gap-8">
            {/* Editorial Serif Headline + Bordered Specialist Identity Card */}
            <header className="flex flex-col items-start">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[#d2efe0] px-3 py-1 font-mono text-xs font-semibold text-[#17343d] tabular-nums">
                  Run {revision.run_number} of {revision.max_runs} used
                </span>
                <span className="rounded-full border border-[rgba(52,94,78,0.2)] bg-[#fcfcf2] px-3 py-1 font-mono text-xs text-[#3a554e] tabular-nums">
                  {revision.revised_word_count} / {revision.word_limit} words verified
                </span>
                {revision.is_demo_simulation ? (
                  <span className="rounded-full bg-[#f7e7b4] px-3 py-1 text-xs font-semibold text-[#5a4a00]">
                    Demo simulation
                  </span>
                ) : null}
              </div>

              <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-[#223b34] sm:text-5xl">
                {revision.preserved_count > 0
                  ? "Your measured pilot stood up — tightened for assessors."
                  : "Evidence-grounded revision ready for submission."}
              </h1>

              {/* Signature Bordered Specialist Identity Card */}
              <div className="mt-7 flex w-full flex-col gap-3 rounded-2xl border-2 border-[#245c4b] bg-[#fcfcf2] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <SpecialistBadge size="sm" ring="blue" label={selectedSpecialist.title} />
                  <div className="min-w-0 text-sm leading-tight">
                    <div className="font-semibold text-[#223b34]">{selectedSpecialist.title}</div>
                    <div className="mt-0.5 text-xs text-[#45605a]">
                      {selectedSpecialist.verified_badge ?? `Hosted by @${selectedSpecialist.seller}`}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span className="rounded-full bg-[#e6efdf] px-2.5 py-1 text-[11px] font-medium text-[#223b34]">
                    IP-protected rules
                  </span>
                  <span className="rounded-full bg-[#d2efe0]/60 px-2.5 py-1 text-[11px] font-medium text-[#17343d]">
                    Zero retention
                  </span>
                </div>
              </div>
            </header>

            <div className="spec-stagger flex flex-col gap-5">
              {/* Mint Score Jump Hero Card */}
              <section className="rounded-3xl bg-[#d2efe0] px-5 py-6 text-[#17343d] sm:px-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold">Assessor Readiness Score</span>
                  <span className="rounded-full bg-[#17343d] px-3 py-1 font-mono text-xs font-semibold text-[#d2efe0] tabular-nums">
                    {scoreDelta >= 0 ? `+${scoreDelta} pts` : `${scoreDelta} pts`}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-baseline gap-3 tabular-nums">
                  <span className="text-2xl font-medium opacity-60 line-through">
                    {revision.score_before}
                  </span>
                  <ArrowRight className="size-5 opacity-70" aria-hidden="true" />
                  <span className="text-5xl font-semibold tracking-tight">
                    {revision.score_after}
                  </span>
                  <span className="text-lg opacity-75">/ 100</span>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 font-mono text-xs">
                  <span className="rounded-full bg-white/70 px-3 py-1 font-medium">
                    {revision.revised_word_count} / {revision.word_limit} words
                  </span>
                  <span className="rounded-full bg-white/70 px-3 py-1 font-medium">
                    0 invented numbers
                  </span>
                  {revision.preserved_count > 0 ? (
                    <span className="rounded-full bg-white/70 px-3 py-1 font-medium">
                      {revision.preserved_count} supported claim preserved
                    </span>
                  ) : null}
                </div>
              </section>

              {/* Before vs After Comparison */}
              <section className="flex flex-col gap-4">
                <h2 className="font-serif text-2xl font-medium tracking-tight text-[#223b34]">
                  Before &amp; After
                </h2>

                {/* Original Draft (Parchment) */}
                <div className="rounded-3xl bg-[#efe7dc] px-5 py-5 text-[#111b21]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                      Original Draft · {countWords(draft)} words
                    </span>
                    {revision.highlighted_before_quote ? (
                      <span className="rounded-full bg-[#f5cdd4] px-2.5 py-0.5 text-[11px] font-semibold text-[#9a0a3a]">
                        Flagged span highlighted
                      </span>
                    ) : (
                      <span className="rounded-full bg-[#d2efe0] px-2.5 py-0.5 text-[11px] font-semibold text-[#17343d]">
                        Claims verified
                      </span>
                    )}
                  </div>
                  <div className="mt-3 whitespace-pre-line text-sm leading-relaxed text-[#262626]">
                    {revision.highlighted_before_quote &&
                    draft.includes(revision.highlighted_before_quote) ? (
                      <>
                        {draft.split(revision.highlighted_before_quote)[0]}
                        <mark className="rounded bg-[#f5cdd4] px-1 py-0.5 text-[#9a0a3a]">
                          {revision.highlighted_before_quote}
                        </mark>
                        {draft.split(revision.highlighted_before_quote).slice(1).join("")}
                      </>
                    ) : (
                      draft
                    )}
                  </div>
                </div>

                {/* Revised Draft (Crisp White + Mint accent border) */}
                <div className="rounded-3xl border-2 border-[#245c4b]/35 bg-[#fcfcf2] px-5 py-5 shadow-[0_8px_28px_-14px_rgba(0,151,103,0.22)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wide text-[#245c4b]">
                      <CheckCircle2 className="size-4" aria-hidden="true" />
                      Revised Application Answer · {revision.revised_word_count} /{" "}
                      {revision.word_limit} words
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyAnswer}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-3 py-1 text-xs font-medium text-[#223b34] transition-colors hover:bg-[#e6efdf] cursor-pointer"
                    >
                      {copiedAnswer ? (
                        <>
                          <Check className="size-3.5 text-[#245c4b]" aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3.5" aria-hidden="true" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                  <div
                    data-revised-draft="true"
                    className="mt-3.5 whitespace-pre-line font-serif text-[1.125rem] leading-[1.68] text-[#223b34]"
                  >
                    {revision.revised_draft}
                  </div>
                </div>
              </section>

              {/* Change Log */}
              <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-5 py-5">
                <h3 className="text-sm font-semibold text-[#223b34]">Grounded Change Log</h3>
                <ul className="mt-3 flex flex-col gap-2 text-sm leading-relaxed text-[#404040]">
                  {revision.changes_summary.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2.5">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#245c4b]" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </section>

              {/* Butter Yellow Open Questions Card (if any) */}
              {revision.open_questions.length > 0 ? (
                <section className="rounded-3xl bg-[#f7e7b4] px-5 py-5 text-[#5a4a00]">
                  <div className="text-sm font-semibold">Open Question for Buyer Confirmation</div>
                  <ul className="mt-2 flex flex-col gap-1.5 text-sm leading-relaxed">
                    {revision.open_questions.map((q, idx) => (
                      <li key={idx}>• {q}</li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {/* Live Follow-Up Correction Box */}
              <section className="rounded-3xl border-2 border-[#245c4b] bg-[#fcfcf2] px-5 py-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-[#223b34]">
                      Send a follow-up correction
                    </h3>
                    <p className="mt-0.5 text-sm text-[#45605a]">
                      Clarify scope or facts — reuses your existing {revision.max_runs}-run
                      entitlement at €0 extra.
                    </p>
                  </div>
                  <span className="rounded-full bg-[#e6efdf] px-3 py-1 font-mono text-xs font-semibold text-[#223b34] tabular-nums">
                    {runsLeft} {runsLeft === 1 ? "run" : "runs"} remaining
                  </span>
                </div>

                <div className="mt-3.5">
                  <button
                    type="button"
                    onClick={() => setFollowUpText(FOLLOW_UP_CHIP)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-3 py-1.5 text-left text-xs font-medium text-[#223b34] transition-colors hover:border-[#245c4b] hover:bg-[#e6efdf] cursor-pointer"
                  >
                    <Sparkles className="size-3.5 shrink-0 text-[#245c4b]" aria-hidden="true" />
                    <span>Fill sample: “{FOLLOW_UP_CHIP}”</span>
                  </button>
                </div>

                <label className="mt-3 block">
                  <span className="sr-only">Follow-up correction</span>
                  <textarea
                    rows={3}
                    value={followUpText}
                    onChange={(e) => setFollowUpText(e.target.value)}
                    placeholder="e.g. Actually, that 14-minute baseline was measured at Site 1 only, not all three sites."
                    className="w-full rounded-2xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2.5 text-sm text-[#223b34] placeholder:text-[#a3a3a3] focus:border-[#245c4b] focus:outline-none"
                  />
                </label>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={applyingFollowUp || !followUpText.trim() || runsLeft === 0}
                    onClick={handleApplyFollowUp}
                    className={BTN_PRIMARY}
                  >
                    <span>
                      {applyingFollowUp
                        ? "Applying follow-up…"
                        : "Apply Follow-Up (€0 · reuses entitlement)"}
                    </span>
                  </button>
                </div>
              </section>

              {/* Bottom Action Bar */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button type="button" onClick={handleCopyAnswer} className={BTN_PRIMARY}>
                  {copiedAnswer ? (
                    <>
                      <Check className="size-4" aria-hidden="true" />
                      <span>Copied Application Answer</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-4" aria-hidden="true" />
                      <span>Copy Application Answer</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep(2);
                    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
                  }}
                  className={BTN_SECONDARY}
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                  <span>Replay Scan</span>
                </button>
              </div>

              {/* Collapsible MCP Snippet */}
              <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-5 py-4">
                <button
                  type="button"
                  aria-expanded={mcpOpen}
                  onClick={() => setMcpOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold text-[#223b34] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Code2 className="size-4 text-[#245c4b]" aria-hidden="true" />
                    <span>Invoke the same specialist from Claude Code or Codex (MCP)</span>
                  </span>
                  <ChevronDown
                    className={`size-4 text-[#45605a] transition-transform ${mcpOpen ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </button>
                {mcpOpen ? (
                  <div className="mt-4 flex flex-col gap-3">
                    <pre className="overflow-x-auto rounded-2xl bg-[#1b3036] p-4 font-mono text-xs leading-relaxed text-[#e5e5e5]">
                      <code>{buildMcpSnippet(selectedSpecialist)}</code>
                    </pre>
                    <div>
                      <button
                        type="button"
                        onClick={handleCopyMcp}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-1.5 text-xs font-medium text-[#223b34] hover:bg-[#e6efdf] cursor-pointer"
                      >
                        {copiedMcp ? (
                          <>
                            <Check className="size-3.5 text-[#245c4b]" aria-hidden="true" />
                            <span>Copied MCP snippet</span>
                          </>
                        ) : (
                          <>
                            <Copy className="size-3.5" aria-hidden="true" />
                            <span>Copy MCP snippet</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            </div>
          </div>
        </BodyTag>
      </div>
    );
  }

  // STEP 1: Select Specialist & Supply Draft + Evidence
  return (
    <div className={embedded ? "flex flex-1 flex-col overflow-hidden rounded-3xl border border-[rgba(52,94,78,0.2)] bg-gradient-to-br from-[#fcfcf2]/95 to-[#eff6e8]/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.45),0_9px_28px_rgba(53,87,74,0.08)]" : "flex flex-1 flex-col bg-[#dce5eb]"}>
      <FunnelHeader
        step={1}
        totalSteps={4}
        embedded={embedded}
        canGoBack={false}
        onBack={() => {}}
        label="1 of 4 — Select Specialist and Supply Draft"
      />

      <BodyTag className={embedded ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 pb-8 pt-6 sm:px-6" : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 pb-20 pt-7 sm:px-6"}>
        {modeToggleSlot}

        <div className="spec-rise flex flex-col gap-2.5">
          <h1 className="font-serif text-4xl font-medium tracking-tight text-pretty text-[#223b34] sm:text-5xl">
            Audit your draft with a hosted specialist.
          </h1>
          <p className="text-base leading-relaxed text-[#45605a] text-pretty">
            Run a free, evidence-grounded diagnostic first. Unlock co-authoring only when the
            specialist proves it catches real flaws without inventing numbers.
          </p>
        </div>

        <div className="spec-stagger flex flex-col gap-5">
          {/* Specialist Selector */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#223b34]">1. Choose a Specialist Capsule</h2>
              <span className="font-mono text-xs text-[#45605a]">
                {liveLoading
                  ? "Checking live market…"
                  : specialists.some((s) => !s.is_demo)
                    ? `${specialists.filter((s) => !s.is_demo).length} live + demo`
                    : "Interactive demo ready"}
              </span>
            </div>

            <div className="grid gap-3">
              {specialists.map((spec) => {
                const isSelected = spec.listing_id === selectedSpecialist.listing_id;
                const baseScore = spec.benchmark?.baseline_score ?? 46;
                const liftScore = spec.benchmark?.specialist_score ?? 86;

                return (
                  <button
                    key={spec.listing_id}
                    type="button"
                    onClick={() => setSelectedId(spec.listing_id)}
                    className={`w-full rounded-3xl border-2 px-5 py-4 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? "border-[#245c4b] bg-[#fcfcf2] shadow-[0_6px_22px_-12px_rgba(47,120,220,0.35)]"
                        : "border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] hover:border-[#56806c]"
                    }`}
                  >
                    <div className="flex items-start gap-3.5">
                      <SpecialistBadge size="md" ring="blue" label={spec.title} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-semibold text-[#223b34]">
                            {spec.title}
                          </span>
                          {spec.is_demo ? (
                            <span className="rounded-full bg-[#f7e7b4] px-2.5 py-0.5 text-[11px] font-semibold text-[#5a4a00]">
                              Interactive Demo
                            </span>
                          ) : (
                            <span className="rounded-full bg-[#d2efe0] px-2.5 py-0.5 text-[11px] font-semibold text-[#17343d]">
                              Live Capsule
                            </span>
                          )}
                        </div>

                        {spec.verified_badge ? (
                          <div className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#245c4b]">
                            <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>{spec.verified_badge}</span>
                          </div>
                        ) : null}

                        <p className="mt-2 text-sm leading-relaxed text-[#3a554e]">
                          {spec.public_summary}
                        </p>

                        <div className="mt-3 flex flex-wrap gap-2 font-mono text-xs">
                          <span className="rounded-full bg-[#d2efe0] px-2.5 py-1 font-semibold text-[#17343d] tabular-nums">
                            Measured lift {baseScore} → {liftScore} / 100
                          </span>
                          <span className="rounded-full bg-[#e6efdf] px-2.5 py-1 text-[#223b34] tabular-nums">
                            {formatEur(spec.price_cents)} · {spec.max_runs_per_order} runs included
                          </span>
                          <span className="rounded-full bg-[#e6efdf] px-2.5 py-1 text-[#245c4b]">
                            Free diagnostic
                          </span>
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Sample Presets */}
          <section className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#223b34]">
                2. Load a Sample Scenario or Paste Your Draft
              </h2>
              <span className="text-xs text-[#45605a]">1-click demo presets</span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {BUYER_PRESETS.map((preset) => {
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

          {/* Question & Draft Form Card */}
          <section className="rounded-3xl border border-[rgba(52,94,78,0.2)] bg-[#fcfcf2] p-5 sm:p-6">
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]">
                  Competition Question
                </span>
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-3.5 py-2 text-sm text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                />
              </label>

              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="buyer-draft-textarea"
                    className="text-xs font-semibold uppercase tracking-wide text-[#3a554e]"
                  >
                    Your Draft Answer
                  </label>
                  <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                    <span className={overLimit ? "font-semibold text-[#e40014]" : "text-[#45605a]"}>
                      {draftWords} / {wordLimit} words
                    </span>
                    <label className="inline-flex items-center gap-1 text-[#45605a]">
                      <span className="sr-only">Word limit</span>
                      <span>limit:</span>
                      <input
                        type="number"
                        min={50}
                        max={4000}
                        value={wordLimit}
                        onChange={(e) => setWordLimit(Math.max(50, Number(e.target.value) || 400))}
                        className="w-16 rounded-lg border border-[rgba(52,94,78,0.2)] bg-[#f4f8ef] px-2 py-0.5 text-xs text-[#223b34]"
                      />
                    </label>
                  </div>
                </div>
                <textarea
                  id="buyer-draft-textarea"
                  rows={8}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setActivePresetId("");
                  }}
                  placeholder="Paste your draft section here…"
                  className="w-full rounded-2xl border border-[rgba(93,126,106,0.42)] bg-[#fcfcf2] px-4 py-3 text-sm leading-relaxed text-[#223b34] placeholder:text-[#a3a3a3] focus:border-[#245c4b] focus:outline-none"
                />
              </div>
            </div>
          </section>

          {/* Structured Buyer Evidence Card */}
          <section className="rounded-3xl bg-[#efe7dc] px-5 py-5 text-[#111b21]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">3. Buyer Evidence Sources</h2>
                <p className="mt-0.5 text-xs text-[#3a554e]">
                  The specialist verifies every number and scope claim strictly against these IDs.
                </p>
              </div>
              <button
                type="button"
                onClick={addEvidenceItem}
                className="inline-flex items-center gap-1 rounded-full bg-[#fcfcf2] px-3 py-1.5 text-xs font-semibold text-[#223b34] shadow-xs transition-colors hover:bg-[#e6efdf] cursor-pointer"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Add evidence</span>
              </button>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              {evidence.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col gap-2 rounded-2xl bg-white/90 p-3 sm:flex-row sm:items-start"
                >
                  <span className="inline-flex h-7 shrink-0 items-center self-start rounded-full bg-[#245c4b] px-2.5 font-mono text-xs font-semibold text-white">
                    {ev.id}
                  </span>
                  <textarea
                    rows={2}
                    aria-label={`Evidence ${ev.id}`}
                    value={ev.text}
                    onChange={(e) => {
                      updateEvidenceText(ev.id, e.target.value);
                      setActivePresetId("");
                    }}
                    placeholder="Paste factual notes, trial logs, or target definition…"
                    className="min-w-0 flex-1 rounded-xl border border-[rgba(52,94,78,0.2)] bg-[#fcfcf2] px-3 py-2 text-sm leading-snug text-[#223b34] focus:border-[#245c4b] focus:outline-none"
                  />
                  {evidence.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Remove ${ev.id}`}
                      onClick={() => removeEvidenceItem(ev.id)}
                      className="inline-flex size-8 shrink-0 items-center justify-center self-end rounded-lg text-[#45605a] hover:bg-[#e6efdf] hover:text-[#e40014] sm:self-start cursor-pointer"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </section>

          {/* Primary 3D CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <button
              type="button"
              disabled={!draft.trim()}
              onClick={handleStartDiagnostic}
              className={BTN_PRIMARY}
            >
              <span>Run Free Diagnostic</span>
              <ArrowRight className="size-5" aria-hidden="true" />
            </button>
            <p className="text-xs text-[#45605a]">
              Zero-retention audit · Seller rules stay hidden server-side
            </p>
          </div>
        </div>
      </BodyTag>
    </div>
  );
}
