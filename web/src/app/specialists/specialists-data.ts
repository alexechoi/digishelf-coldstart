export interface EvidenceItem {
  id: string;
  text: string;
}

export interface SpecialistCapsuleMeta {
  capsule_id: string;
  listing_id: string;
  seller: string;
  slug: string;
  version: number;
  title: string;
  public_summary: string;
  verified_badge: string | null;
  required_inputs: string[];
  benchmark: {
    baseline_score?: number;
    specialist_score?: number;
    counterexample_false_rewrites?: number;
    [key: string]: number | boolean | undefined;
  } | null;
  max_runs_per_order: number;
  has_free_diagnostic: boolean;
  price_cents: number;
  is_demo?: boolean;
}

export interface ReviewFinding {
  draft_quote: string;
  criterion_id: string;
  problem: string;
  buyer_evidence_ids: string[];
  action: "rewrite" | "remove_claim" | "ask_buyer";
  instruction: string;
}

export interface DiagnosticResult {
  mode: "free_diagnostic";
  is_demo_simulation: boolean;
  headline: string;
  subheadline: string;
  score: number;
  projected_score: number;
  max_score: number;
  word_count: number;
  word_limit: number;
  over_word_limit: boolean;
  findings: ReviewFinding[];
  preserved_claims: {
    draft_quote: string;
    buyer_evidence_ids: string[];
    note: string;
  }[];
  unlock_price_cents: number;
}

export interface RevisionResult {
  is_demo_simulation: boolean;
  score_before: number;
  score_after: number;
  findings: ReviewFinding[];
  revised_draft: string;
  highlighted_before_quote: string | null;
  open_questions: string[];
  changes_summary: string[];
  run_number: number;
  max_runs: number;
  word_limit: number;
  revised_word_count: number;
  preserved_count: number;
}

export interface ConditionalRule {
  id: string;
  when: string;
  inspect: string;
  if_supported: string;
  if_unsupported: string;
  if_ambiguous: string;
  rationale: string;
  local_quote: string;
  local_source_label: string;
  verdict: "positive_and_counterexample_passed";
}

export interface ExtractionResult {
  abstained: boolean;
  abstain_reason?: string;
  headline: string;
  subheadline: string;
  redaction: {
    secrets_scrubbed: number;
    emails_scrubbed: number;
    entities_scrubbed: number;
    scrubbed_terms: string[];
    lines_scanned: number;
  };
  rules: ConditionalRule[];
  counterexample_gate: {
    passed: boolean;
    positive_note: string;
    counterexample_note: string;
  };
}

export const DEMO_SPECIALIST: SpecialistCapsuleMeta = {
  capsule_id: "cap_demo_innovate_uk_need_v1",
  listing_id: "lst_demo_innovate_uk_q1",
  seller: "ukri-grant-reviewer",
  slug: "innovate-uk-need-reviewer",
  version: 1,
  title: "Innovate UK Need & Challenge Reviewer",
  public_summary:
    "Audits Smart Grant Q1 (Need or Challenge) drafts against buyer-supplied operational evidence, catching ungrounded pilot claims, scope inflation, and assessor rubric gaps without inventing numbers.",
  verified_badge: "Verified £600K Innovate UK Recipient (UKRI)",
  required_inputs: ["question", "draft", "buyer_evidence", "word_limit"],
  benchmark: {
    baseline_score: 46,
    specialist_score: 86,
    counterexample_false_rewrites: 0,
  },
  max_runs_per_order: 5,
  has_free_diagnostic: true,
  price_cents: 1500,
  is_demo: true,
};

export interface BuyerPreset {
  id: "target-as-pilot" | "counterexample-measured";
  label: string;
  shortDesc: string;
  question: string;
  wordLimit: number;
  draft: string;
  evidence: EvidenceItem[];
}

export const BUYER_PRESETS: BuyerPreset[] = [
  {
    id: "target-as-pilot",
    label: "Sample 1: Target disguised as pilot result",
    shortDesc: "14-min Site 1 baseline; 50% is only an R&D target — draft overclaims.",
    question:
      "Q1 — Need or Challenge: What is the business need, technological challenge or market opportunity behind your innovation? (Max 400 words)",
    wordLimit: 400,
    evidence: [
      {
        id: "ev-1",
        text: "Manual QA inspection currently takes 14 minutes per unit across our packaging line at Site 1 (baseline time-motion study, Q4).",
      },
      {
        id: "ev-2",
        text: "Our engineering objective for the proposed 12-month R&D project is to reduce manual inspection time by 50% (target: 7 minutes per unit).",
      },
    ],
    draft:
      "UK mid-market food and medical packaging lines still rely heavily on manual visual quality assurance before palletisation. Our operations team faces a severe throughput bottleneck because manual QA inspection currently takes 14 minutes per unit, limiting shift output and driving overtime costs during seasonal peaks. Off-the-shelf optical scanners fail on reflective multi-layer films and produce excessive false rejects, leaving manufacturers trapped between slow manual checks and costly rework.\n\nOur early pilot already achieved a 50% reduction in inspection time across all three UK manufacturing sites, cutting manual QA from 14 minutes to 7 minutes per unit. Building on that momentum, this 12-month R&D project will deploy adaptive multi-spectral vision models and closed-loop conveyor telemetry so line operators can clear batches twice as fast while preserving full traceability for retail compliance audits.\n\nSolving this bottleneck unlocks measurable productivity gains across UK contract packers who cannot afford enterprise robotic inspection cells. Without grant co-funding, the technical uncertainty around low-contrast crease detection under high-speed line vibration prevents us from committing the required engineering capital.",
  },
  {
    id: "counterexample-measured",
    label: "Sample 2: Counterexample — 50% actually measured",
    shortDesc: "6-week 3-site pilot proved 14 min → 7 min; 0 false rewrites.",
    question:
      "Q1 — Need or Challenge: What is the business need, technological challenge or market opportunity behind your innovation? (Max 400 words)",
    wordLimit: 400,
    evidence: [
      {
        id: "ev-1",
        text: "Completed 6-week live pilot across 3 UK sites (Sites 1, 2, and 3) reduced manual QA inspection time from 14 minutes to 7 minutes per unit (50% measured reduction, n = 420 units).",
      },
      {
        id: "ev-2",
        text: "Line supervisors at all 3 sites signed off the pilot throughput log and confirmed zero increase in defect escape rate across the 420 inspected units.",
      },
    ],
    draft:
      "Mid-market UK packaging plants remain bottlenecked by manual visual quality assurance on reflective multi-layer films, where legacy camera rigs trigger excessive false rejects. Prior to intervention, our baseline manual QA inspection required 14 minutes per unit, constraining shift throughput and creating costly seasonal overtime.\n\nOur 6-week pilot across three UK sites reduced manual QA inspection time by 50%, cutting unit checks from 14 minutes to 7 minutes across 420 inspected units with zero increase in defect escape rate. While this controlled trial validates the core vision pipeline under stable line lighting, industrialising the system for high-vibration, multi-SKU production lines still presents substantial R&D risk.\n\nThis project tackles the remaining technical challenge of real-time domain adaptation across variable film reflectivity and conveyor speeds, enabling contract packers to scale verified inspection throughput without capital-intensive robotic cells.",
  },
];

export const FOLLOW_UP_CHIP =
  "Actually, that 14-minute baseline was measured at Site 1 only, not all three sites.";

export interface SellerPreset {
  id: "grant-correction" | "outcome-only";
  label: string;
  shortDesc: string;
  slug: string;
  title: string;
  badge: string;
  priceEur: number;
  redactTerms: string;
  beforeDraft: string;
  feedback: string;
  afterDraft: string;
}

export const SELLER_PRESETS: SellerPreset[] = [
  {
    id: "grant-correction",
    label: "Load Grant Correction Exchange",
    shortDesc: "Before draft + consultant objection + clean revision with private entities & token.",
    slug: "innovate-uk-need-reviewer",
    title: "Innovate UK Need & Challenge Reviewer",
    badge: "Verified £600K Innovate UK Recipient (UKRI)",
    priceEur: 15,
    redactTerms: "AquaFade, Pentaform",
    beforeDraft:
      "At AquaFade, our internal QA check currently takes 14 minutes per unit on the Pentaform line (contact founder@aquafade.co.uk, telemetry key sk-live-9f8a2c4e1b7d40a1). Our early pilot already achieved a 50% reduction in inspection time across all three UK sites, dropping checks from 14 minutes to 7 minutes per unit.",
    feedback:
      "UKRI assessors immediately dock Q1 when an R&D target is framed as a completed pilot result. AquaFade's 50% drop is still the project objective—not measured across three sites. Separate what is measured today (14 min/unit at Site 1) from the proposed target (50% reduction to 7 min/unit), and only preserve a pilot reduction claim if the applicant supplies measured multi-site trial logs.",
    afterDraft:
      "Baseline time-motion logs at Site 1 confirm manual visual inspection currently requires 14 minutes per unit. The technical objective of this 12-month R&D project is to achieve a 50% reduction in inspection time—targeting 7 minutes per unit—before staged validation across additional UK sites during later work packages.",
  },
  {
    id: "outcome-only",
    label: "Load Outcome-Only Meeting Transcript (Abstention Test)",
    shortDesc: "Mentions £600K grant win with zero draft correction — must abstain.",
    slug: "grant-win-celebration",
    title: "Grant Win Meeting Notes",
    badge: "Verified £600K Innovate UK Recipient (UKRI)",
    priceEur: 15,
    redactTerms: "AquaFade, Pentaform",
    beforeDraft:
      "Team sync transcript (10:15): Huge news everyone — AquaFade just got the formal offer letter for our £600K Innovate UK grant! Huge shoutout to the Pentaform engineering partners and founder@aquafade.co.uk for getting this across the line.",
    feedback:
      "Partner reply (10:18): Amazing milestone, £600K gives us 12 months of runway. Let's book lunch next week to celebrate and kick off hiring.",
    afterDraft:
      "Action items: Send signed grant acceptance pack by Friday, share press release draft with investors, and schedule kickoff workshop.",
  },
];

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function formatEur(cents: number): string {
  const euros = cents / 100;
  return Number.isInteger(euros) ? `€${euros}` : `€${euros.toFixed(2)}`;
}

/** Parses public GET /api/market/listings payload and extracts any published specialist capsules. */
export function parseLiveSpecialists(raw: unknown): SpecialistCapsuleMeta[] {
  if (!Array.isArray(raw)) return [];
  const list: SpecialistCapsuleMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const spec = rec.specialist;
    if (!spec || typeof spec !== "object") continue;
    const s = spec as Record<string, unknown>;
    if (typeof s.capsule_id !== "string" || typeof s.listing_id !== "string" || typeof s.title !== "string") {
      continue;
    }
    list.push({
      capsule_id: s.capsule_id,
      listing_id: s.listing_id,
      seller: typeof s.seller === "string" ? s.seller : typeof rec.seller === "string" ? rec.seller : "specialist",
      slug: typeof s.slug === "string" ? s.slug : "specialist",
      version: typeof s.version === "number" ? s.version : 1,
      title: s.title,
      public_summary:
        typeof s.public_summary === "string"
          ? s.public_summary
          : typeof rec.description === "string"
            ? rec.description
            : "",
      verified_badge: typeof s.verified_badge === "string" ? s.verified_badge : null,
      required_inputs: Array.isArray(s.required_inputs)
        ? s.required_inputs.filter((x): x is string => typeof x === "string")
        : ["question", "draft", "buyer_evidence"],
      benchmark: s.benchmark && typeof s.benchmark === "object" ? (s.benchmark as SpecialistCapsuleMeta["benchmark"]) : null,
      max_runs_per_order: typeof s.max_runs_per_order === "number" ? s.max_runs_per_order : 5,
      has_free_diagnostic: Boolean(s.has_free_diagnostic ?? true),
      price_cents: typeof rec.price_cents === "number" ? rec.price_cents : 1500,
      is_demo: false,
    });
  }
  return list;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function extractNumbers(text: string): string[] {
  return text.match(/(?<![\w.])\d+(?:[.,]\d+)*(?:%)?/g) ?? [];
}

/** Deterministic grounded diagnostic matching api/src/api/specialists.py invariants:
 *  - Verbatim draft_quote must appear in buyer's draft
 *  - Every buyer_evidence_id must exist in buyer_evidence
 *  - Supported claims (counterexample) are preserved with 0 false rewrites. */
export function runDemoDiagnostic(
  draft: string,
  evidence: EvidenceItem[],
  wordLimit: number,
  specialist: SpecialistCapsuleMeta
): DiagnosticResult {
  const sentences = splitSentences(draft);
  const wordCount = countWords(draft);
  const overWordLimit = wordCount > wordLimit;
  const evTextAll = evidence.map((e) => e.text).join(" ").toLowerCase();
  const evIds = evidence.map((e) => e.id);

  // Check if evidence substantiates a completed multi-site 50% pilot
  const evidenceProvesPilot =
    /(completed|live|measured|proven|validated).*(pilot|trial)/i.test(evTextAll) &&
    /(50%|7 minutes)/i.test(evTextAll);

  const evidenceMarksTarget =
    /(objective|target|proposed|goal|aim)/i.test(evTextAll) && /(50%|7 minutes)/i.test(evTextAll);

  const findings: ReviewFinding[] = [];
  const preservedClaims: DiagnosticResult["preserved_claims"] = [];

  // Look for pilot / reduction sentence in draft
  const pilotSentence = sentences.find((s) => /(pilot|trial|achieved|reduced|50%)/i.test(s));

  if (pilotSentence && evidenceProvesPilot && !evidenceMarksTarget) {
    // Counterexample path: claim IS supported by evidence — preserve it!
    preservedClaims.push({
      draft_quote: pilotSentence,
      buyer_evidence_ids: evIds.slice(0, 2),
      note: "Claim is directly substantiated by your supplied pilot records (measured 14 min → 7 min across 3 sites). Preserved verbatim — zero forced rewrites.",
    });
  } else if (pilotSentence && evidenceMarksTarget) {
    // Case 1: Target disguised as completed pilot result
    const targetEv = evidence.find((e) => /(target|objective|50%)/i.test(e.text));
    const baselineEv = evidence.find((e) => /(14|baseline|site 1)/i.test(e.text));
    const linked = [baselineEv?.id, targetEv?.id].filter((id): id is string => Boolean(id));

    findings.push({
      draft_quote: pilotSentence,
      criterion_id: "evidence-target-vs-measured",
      problem:
        "Draft frames an unachieved R&D objective (50% reduction) as a completed pilot outcome, directly contradicting your supplied evidence.",
      buyer_evidence_ids: linked.length ? linked : evIds.slice(0, 2),
      action: "rewrite",
      instruction:
        "Separate your measured baseline from your proposed 12-month R&D target and remove the unverified completed-pilot assertion.",
    });

    if (/all three|three uk|multi-site/i.test(pilotSentence) && /site 1/i.test(evTextAll) && !/sites 1, 2, and 3|3 uk sites|all 3 sites/i.test(evTextAll)) {
      findings.push({
        draft_quote: pilotSentence,
        criterion_id: "scope-site-boundary",
        problem:
          "Multi-site claim ('across all three UK manufacturing sites') exceeds the documented baseline scope (Site 1 only in ev-1).",
        buyer_evidence_ids: baselineEv ? [baselineEv.id] : evIds.slice(0, 1),
        action: "ask_buyer",
        instruction:
          "Confirm whether the 14-minute baseline was recorded solely at Site 1 or replicated across additional sites.",
      });
    }
  } else {
    // Generic custom-draft check: look for ungrounded numbers absent from buyer_evidence
    const suppliedNumbers = new Set(extractNumbers(evidence.map((e) => e.text).join(" ")));
    for (const s of sentences) {
      const nums = extractNumbers(s).filter((n) => n !== "12" && !suppliedNumbers.has(n));
      if (nums.length > 0 && findings.length < 2) {
        findings.push({
          draft_quote: s,
          criterion_id: "ungrounded-quantification",
          problem: `Quantitative claim (${nums.slice(0, 3).join(", ")}) does not appear in your supplied buyer evidence.`,
          buyer_evidence_ids: evIds.slice(0, 1),
          action: "ask_buyer",
          instruction:
            "Attach a supporting evidence item for these figures or reframe them explicitly as R&D targets rather than measured results.",
        });
      }
    }
  }

  if (overWordLimit && sentences.length > 0) {
    findings.push({
      draft_quote: sentences[sentences.length - 1],
      criterion_id: "word-limit-compliance",
      problem: `Draft exceeds the ${wordLimit}-word competition limit (${wordCount} words supplied).`,
      buyer_evidence_ids: [],
      action: "remove_claim",
      instruction: `Trim repetition and tighten problem framing so the submission lands comfortably under ${wordLimit} words.`,
    });
  }

  const isClean = findings.length === 0;
  const baselineScore = isClean ? 88 : Math.max(38, 66 - findings.length * 10 - (overWordLimit ? 6 : 0));
  const projectedScore = isClean ? 92 : Math.min(92, Math.max(86, specialist.benchmark?.specialist_score ?? 86));

  return {
    mode: "free_diagnostic",
    is_demo_simulation: true,
    headline: isClean
      ? "Your claims hold up — no forced rewrites."
      : findings.length === 1
        ? "One unsupported claim is costing you this grant."
        : "Unsupported scope and pilot claims are capping your assessor score.",
    subheadline: isClean
      ? "Every material figure in your draft matches the supplied buyer evidence. The specialist preserved your measured pilot claim verbatim."
      : "UKRI assessors cross-check claimed pilot outcomes against baseline evidence. Fixing these grounded findings removes the primary scoring penalty.",
    score: baselineScore,
    projected_score: projectedScore,
    max_score: 100,
    word_count: wordCount,
    word_limit: wordLimit,
    over_word_limit: overWordLimit,
    findings: findings.slice(0, 3),
    preserved_claims: preservedClaims,
    unlock_price_cents: specialist.price_cents,
  };
}

/** Produces an evidence-grounded revision within the word limit (and supports live follow-up updates). */
export function runDemoRevision(
  draft: string,
  evidence: EvidenceItem[],
  wordLimit: number,
  diagnostic: DiagnosticResult,
  runNumber: number,
  maxRuns: number,
  buyerUpdate?: string
): RevisionResult {
  const isCleanCounterexample = diagnostic.findings.length === 0 && diagnostic.preserved_claims.length > 0;
  const hasSite1Clarification = Boolean(
    buyerUpdate && /(site\s*1|only|single site|not all three|one site)/i.test(buyerUpdate)
  );
  const hasCustomUpdate = Boolean(buyerUpdate && buyerUpdate.trim().length > 0);

  if (isCleanCounterexample) {
    const revised = [
      "Mid-market UK food and medical packaging plants remain bottlenecked by manual visual quality assurance on reflective multi-layer films, where conventional optical rigs trigger excessive false rejects. Prior to intervention, baseline manual QA inspection required 14 minutes per unit, constraining shift throughput and driving avoidable seasonal overtime across production lines.",
      "",
      "Our completed 6-week live pilot across 3 UK sites (Sites 1, 2, and 3) directly validated the core technical hypothesis: manual QA inspection time dropped by 50%, from 14 minutes to 7 minutes per unit across 420 inspected units [ev-1]. Line supervisors at all 3 sites signed off the throughput log and confirmed zero increase in defect escape rate across the full 420-unit sample [ev-2].",
      "",
      "While this measured 3-site trial proves baseline feasibility under controlled lighting and single-SKU changeovers, commercial deployment across high-vibration, multi-SKU contract packaging lines still carries clear R&D uncertainty. Existing models degrade when film reflectivity shifts mid-run or when conveyor vibration introduces motion blur, preventing full-scale rollout without further algorithmic work.",
      "",
      "This project addresses that specific industrialisation gap by developing real-time domain adaptation and closed-loop conveyor telemetry tuned to multi-layer reflective substrates. Grant co-funding enables UK mid-market contract packers to scale a verified 50% inspection-time reduction without investing in capital-intensive robotic inspection cells.",
      hasCustomUpdate ? `\nBuyer clarification incorporated: ${buyerUpdate!.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const changes = [
      "Preserved your measured 50% pilot reduction (14 min → 7 min across 3 UK sites, n = 420) verbatim from ev-1 and ev-2.",
      "Sharpened the distinction between completed pilot validation and remaining industrial R&D uncertainty for UKRI assessors.",
      "Kept all figures strictly grounded in supplied evidence with zero invented metrics.",
    ];
    if (hasCustomUpdate) {
      changes.push(`Applied follow-up note: "${buyerUpdate!.trim()}"`);
    }

    return {
      is_demo_simulation: true,
      score_before: diagnostic.score,
      score_after: hasCustomUpdate ? 94 : 92,
      findings: [],
      revised_draft: revised,
      highlighted_before_quote: null,
      open_questions: [],
      changes_summary: changes,
      run_number: runNumber,
      max_runs: maxRuns,
      word_limit: wordLimit,
      revised_word_count: countWords(revised),
      preserved_count: diagnostic.preserved_claims.length,
    };
  }

  // Standard grounded rewrite for Case 1 (and custom drafts with findings)
  const siteScopeSentence = hasSite1Clarification
    ? "Measured baseline time-motion logs from our Q4 study confirm that manual QA inspection currently takes 14 minutes per unit on our packaging line at Site 1 only [ev-1]. Rather than extrapolating that single-site figure across additional UK facilities, multi-site baseline replication will be conducted during Work Package 1 before line deployment expands."
    : "Measured baseline time-motion logs from our Q4 study confirm that manual QA inspection currently takes 14 minutes per unit on our packaging line at Site 1 [ev-1]. That manual bottleneck caps shift throughput, delays pallet release before retail cut-offs, and forces avoidable overtime whenever contract volumes spike during seasonal peaks.";

  const customClarificationParagraph =
    hasCustomUpdate && !hasSite1Clarification
      ? `\n\nIncorporated buyer operational clarification: ${buyerUpdate!.trim()} All project milestones remain strictly anchored to documented evidence and staged validation gates.`
      : "";

  const revised = [
    "UK mid-market food and medical contract packers face an acute operational bottleneck in final visual quality assurance prior to palletisation. Off-the-shelf optical scanners routinely misread reflective multi-layer packaging films, mistaking specular glare for seal defects and generating unacceptable false-reject rates. As a result, manufacturers remain dependent on slow manual inspection cycles that restrict effective line capacity, inflate unit labour costs, and create recurring compliance audit pressure.",
    "",
    siteScopeSentence,
    "",
    "Crucially, this proposal separates established operational evidence from forward-looking R&D ambition. Our engineering objective for the proposed 12-month R&D project is to reduce manual inspection time by 50%, moving from the documented 14-minute baseline to a target of 7 minutes per unit [ev-2]. Reaching that target requires solving genuine technical uncertainty that commercial camera vendors have not resolved: reliably detecting low-contrast seal creases and foreign-body inclusions on reflective films under high-speed conveyor vibration without elevating defect escape rates or slowing line changeover.",
    "",
    "To de-risk industrial adoption, the technical programme pairs adaptive multi-spectral imaging models with closed-loop conveyor telemetry and full operator-in-the-loop audit trails for supermarket and healthcare traceability. Initial technical validation will anchor directly on the documented Site 1 packaging line where Q4 baseline timing is already verified [ev-1], establishing quantitative false-reject and cycle-time acceptance gates before any wider commercial rollout across UK packaging facilities.",
    "",
    "Solving this challenge unlocks a practical, high-ROI productivity step-change for UK mid-market contract packers who cannot justify capital-intensive enterprise robotic inspection cells or lengthy factory retrofits. Without Innovate UK grant co-funding, the technical uncertainty around reflective-substrate variance under live conveyor vibration prevents committing the upfront engineering capital required to bridge the gap between our verified 14-minute manual baseline and our 7-minute target [ev-1, ev-2]." +
      customClarificationParagraph,
  ].join("\n");

  const changes = [
    "Removed unsupported completed-pilot claim and reframed the 50% reduction (target: 7 min/unit) explicitly as the proposed 12-month R&D objective [ev-2].",
    "Grounded the 14-minute manual QA baseline strictly in the Q4 time-motion study at Site 1 [ev-1] with zero invented metrics.",
    "Added explicit R&D technical uncertainty and UK contract-packer market need aligned to UKRI Q1 assessor criteria.",
  ];

  const openQuestions = hasSite1Clarification
    ? []
    : [
        "Was the 14-minute manual QA baseline measured solely at Site 1, or replicated across Sites 2 and 3?",
      ];

  if (hasSite1Clarification) {
    changes.push(
      "Applied buyer follow-up: explicitly scoped the 14-minute baseline to Site 1 only and moved multi-site baselining into Work Package 1."
    );
  } else if (hasCustomUpdate) {
    changes.push(`Applied buyer follow-up: "${buyerUpdate!.trim()}"`);
  }

  return {
    is_demo_simulation: true,
    score_before: diagnostic.score,
    score_after: hasSite1Clarification ? 90 : hasCustomUpdate ? 88 : 86,
    findings: diagnostic.findings,
    revised_draft: revised,
    highlighted_before_quote: diagnostic.findings[0]?.draft_quote ?? null,
    open_questions: openQuestions,
    changes_summary: changes,
    run_number: runNumber,
    max_runs: maxRuns,
    word_limit: wordLimit,
    revised_word_count: countWords(revised),
    preserved_count: 0,
  };
}

/** Local-first redaction & rule extraction simulator matching scripts/extract_specialist.py semantics. */
export function runLocalExtractionSimulation(input: {
  beforeDraft: string;
  feedback: string;
  afterDraft: string;
  redactTerms: string;
}): ExtractionResult {
  const combined = [input.beforeDraft, input.feedback, input.afterDraft].join("\n");
  const linesScanned = combined
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean).length;

  const secretMatches = combined.match(/\b(?:sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|Bearer\s+[a-zA-Z0-9._-]{10,})\b/g) ?? [];
  const emailMatches = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];

  const terms = input.redactTerms
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  let entityMatches = 0;
  const scrubbedTermsFound: string[] = [];
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = combined.match(new RegExp(escaped, "gi"));
    if (matches && matches.length > 0) {
      entityMatches += matches.length;
      scrubbedTermsFound.push(term);
    }
  }

  const scrubText = (raw: string) => {
    let out = raw
      .replace(/\b(?:sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|Bearer\s+[a-zA-Z0-9._-]{10,})\b/g, "[REDACTED_SECRET]")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
    for (const term of terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped, "gi"), "[PRIVATE_ENTITY]");
    }
    return out;
  };

  // Detect whether there is an actual draft correction / procedural objection vs outcome-only chatter
  const hasProceduralCorrection =
    /(target|objective|pilot|baseline|assessor|separate|overclaim|evidence|preserve|dock|unsupported|revise|rewrite|scope|claim)/i.test(
      input.feedback + " " + input.afterDraft
    ) &&
    input.beforeDraft.trim().length > 20 &&
    input.afterDraft.trim().length > 20 &&
    !/(huge news|celebrate|kick off hiring|press release|lunch next week)/i.test(combined);

  if (!hasProceduralCorrection) {
    return {
      abstained: true,
      abstain_reason:
        "0 procedural rules extracted — found outcome claim (£600K grant) but no draft correction. Supply one criticized section and its revision.",
      headline: "No teachable procedure found.",
      subheadline:
        "Local extractor abstained automatically. Publishing requires at least one concrete before/after draft correction so buyers never receive generic advice.",
      redaction: {
        secrets_scrubbed: secretMatches.length,
        emails_scrubbed: emailMatches.length,
        entities_scrubbed: entityMatches,
        scrubbed_terms: scrubbedTermsFound,
        lines_scanned: Math.max(3, linesScanned),
      },
      rules: [],
      counterexample_gate: {
        passed: false,
        positive_note: "No procedural before → after correction pair detected in selected sources.",
        counterexample_note: "Counterexample validation skipped because 0 candidate rules were compiled.",
      },
    };
  }

  const cleanQuote = (text: string, maxLen = 280) => {
    const scrubbed = scrubText(text.trim());
    if (scrubbed.length <= maxLen) return scrubbed;
    const cut = scrubbed.slice(0, maxLen).replace(/\s+\S*$/, "");
    return `${cut}…`;
  };

  const rules: ConditionalRule[] = [
    {
      id: "rule-1",
      when: "A draft asserts a percentage improvement or completed pilot outcome in the Need or Challenge section",
      inspect:
        "Cross-check the claimed metric and completion verb ('achieved', 'reduced', 'pilot') against buyer_evidence items to verify whether the figure is measured or only a proposed target",
      if_supported:
        "Preserve the buyer's measured pilot claim verbatim and cite the supporting buyer_evidence ID without manufacturing criticism",
      if_unsupported:
        "Flag the exact verbatim draft quote, separate the documented baseline from the proposed R&D target, and remove the unverified pilot-completion framing",
      if_ambiguous:
        "Ask the buyer to confirm whether the metric came from a signed-off trial log or remains a project objective",
      rationale:
        "UKRI assessors penalise applications that blur project targets with completed pilot evidence, while penalising reviewers who falsely erase legitimately measured pilot logs.",
      local_quote: cleanQuote(input.feedback),
      local_source_label: "consultant_notes.md · block b2 (stays local)",
      verdict: "positive_and_counterexample_passed",
    },
    {
      id: "rule-2",
      when: "A draft extrapolates baseline measurements across multiple sites or facilities",
      inspect:
        "Verify whether buyer_evidence documents measurements at every claimed site or only at a single baseline site",
      if_supported:
        "Retain multi-site scope as written and anchor it directly to the buyer's multi-site evidence log",
      if_unsupported:
        "Restrict the baseline claim to the documented site(s) only and frame broader rollout as a staged project work package",
      if_ambiguous:
        "Ask the buyer which specific sites recorded the baseline measurement before rewriting",
      rationale:
        "Scope inflation beyond documented baseline sites triggers credibility flags during independent technical assessment.",
      local_quote: cleanQuote(input.afterDraft),
      local_source_label: "draft_after.md · block b3 (stays local)",
      verdict: "positive_and_counterexample_passed",
    },
  ];

  return {
    abstained: false,
    headline: "Two conditional rules extracted. Zero client data inside.",
    subheadline:
      "Review the generalized procedures below. Raw transcripts, redacted client names, and local quotes never leave your machine.",
    redaction: {
      secrets_scrubbed: secretMatches.length,
      emails_scrubbed: emailMatches.length,
      entities_scrubbed: entityMatches,
      scrubbed_terms: scrubbedTermsFound,
      lines_scanned: Math.max(3, linesScanned),
    },
    rules,
    counterexample_gate: {
      passed: true,
      positive_note: "Flagged unverified 50% pilot claim when evidence listed 50% as an R&D target.",
      counterexample_note: "Preserved 50% pilot claim with 0 false rewrites when evidence proved a 6-week 3-site trial.",
    },
  };
}

export function buildCliCommand(opts: {
  slug: string;
  title: string;
  badge: string;
  priceEur: number;
  redactTerms: string;
}): string {
  const safeSlug = opts.slug.trim() || "innovate-uk-need-reviewer";
  const safeTitle = (opts.title.trim() || "Innovate UK Need & Challenge Reviewer").replace(/"/g, '\\"');
  const safeBadge = (opts.badge.trim() || "Verified £600K Innovate UK Recipient (UKRI)").replace(/"/g, '\\"');
  const safeRedact = opts.redactTerms.trim().replace(/"/g, '\\"');
  return [
    "uv run --project api python scripts/extract_specialist.py \\",
    "  --before draft_before.md \\",
    "  --feedback consultant_notes.md \\",
    "  --after draft_after.md \\",
    `  --slug ${safeSlug} \\`,
    `  --title "${safeTitle}" \\`,
    `  --badge "${safeBadge}" \\`,
    `  --price-eur ${opts.priceEur || 15} \\`,
    safeRedact ? `  --redact-terms "${safeRedact}" \\` : null,
    "  --out capsule.json",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildMcpSnippet(specialist: SpecialistCapsuleMeta): string {
  return `// 1. Free diagnostic — grounded findings, zero prompt disclosure
await mcp.callTool("diagnose_with_specialist", {
  listing_id: "${specialist.listing_id}",
  question: "Q1 — Need or Challenge (Max 400 words)",
  draft: buyerDraft,
  buyer_evidence: [
    { id: "ev-1", text: "Manual QA takes 14 min/unit at Site 1 (Q4 baseline)." },
    { id: "ev-2", text: "12-month R&D target: 50% reduction (7 min/unit)." }
  ],
  word_limit: 400
});

// 2. Paid co-authoring + follow-up revisions (reuses 5-run entitlement)
await mcp.callTool("invoke_specialist", {
  listing_id: "${specialist.listing_id}",
  order_id: order.id,
  request_id: crypto.randomUUID(),
  artifact_version: 2,
  question: "Q1 — Need or Challenge (Max 400 words)",
  draft: buyerDraft,
  buyer_evidence: buyerEvidence,
  buyer_update: "${FOLLOW_UP_CHIP}",
  word_limit: 400
});`;
}
