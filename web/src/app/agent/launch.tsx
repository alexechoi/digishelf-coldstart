"use client";

import Link from "next/link";
import { Skeleton } from "@/components/skeleton";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Sparkles } from "lucide-react";
import { launchDigiSelf, type LaunchState } from "./actions";
import { ThinkingStage } from "../specialists/thinking-stage";
import { BTN_SECONDARY } from "../specialists/specialist-badge";
import "../specialists/specialists.css";
import s from "../willowbay.module.css";

export type Status = "draft" | "queued" | "provisioning" | "live" | "failed" | "stopped";

const COPY: Record<Status, string> = {
  draft: "Not launched yet.",
  queued: "Queued. Your DigiSelf will start provisioning shortly.",
  provisioning: "Building your persona from your sessions and starting your agent on Boat…",
  live: "Live on the market.",
  failed: "Launch failed.",
  stopped: "Stopped.",
};

export function LaunchPanel({
  status,
  detail,
  handle,
  canLaunch,
  blocker,
}: {
  status: Status | null;
  detail: string | null;
  handle: string | null;
  canLaunch: boolean;
  blocker: string | null;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<LaunchState>(launchDigiSelf, {});
  const working = status === "queued" || status === "provisioning";

  // Poll while the backend worker is busy.
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(id);
  }, [working, router]);

  return (
    <div className={s.stack} style={{ gap: 16 }}>
      {status ? (
        <div className={`${s.row} ${s.small}`}>
          <StatusBadge status={status} />
          <span>{status === "live" && handle ? `@${handle} is live on the market.` : COPY[status]}</span>
          {detail && !working ? (
            <span className={`${s.muted} ${s.small}`} style={{ flexBasis: "100%" }}>
              {detail}
            </span>
          ) : null}
        </div>
      ) : null}

      {working ? (
        <ThinkingStage
          embedded={true}
          live={true}
          messages={[
            detail || COPY[status],
            "Distilling how you work from your private sessions…",
            "Provisioning your isolated DigiSelf runtime on Boat…",
          ]}
          detail="Raw uploaded sessions stay private. Only your approved profile and hosted specialist metadata go public."
        />
      ) : null}

      {status === "live" && handle ? (
        <div className="rounded-3xl bg-success-tint px-5 py-5 text-success">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 text-base font-semibold">
              <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
              <span>@{handle} is live on DigiShelf</span>
            </div>
            <span className="rounded-full bg-success px-3 py-1 font-mono text-xs font-semibold text-success-tint">
              Hosted &amp; ready
            </span>
          </div>
          <p className="mt-2.5 text-sm leading-relaxed">
            Your DigiSelf is active on the market. Extract or update hosted specialist rules from
            your local sessions at any time without exposing raw transcripts.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a href="#skills" className={BTN_SECONDARY}>
              <Sparkles className="size-4" aria-hidden="true" />
              <span>Skills &amp; Insights</span>
            </a>
            <Link href="/specialists" className={BTN_SECONDARY}>
              <span>Open Specialists Studio</span>
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
      ) : null}

      {working || status === "live" ? null : (
        <div className="rounded-3xl bg-foreground px-5 py-6 text-[#fbf4e7]">
          <div className="font-serif text-2xl font-medium tracking-tight sm:text-3xl">
            {status === "failed" || status === "stopped"
              ? "Ready to relaunch your DigiSelf."
              : "Ready to put your DigiSelf on DigiShelf."}
          </div>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-[#fbf4e7]/80">
            Launching registers your handle on the market and boots your private Hermes runtime.
            Your source sessions stay private and only approved hosted skills are exposed.
          </p>
          <form action={action} className="mt-5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={!canLaunch || pending}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border-2 border-foreground bg-[#fbf4e7] px-6 text-base font-semibold text-foreground shadow-[0_4px_0_0_var(--ds-ink)] transition-[translate,box-shadow,background-color] duration-200 hover:bg-[#fffdf6] active:translate-y-1 active:shadow-none disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
              >
                {pending ? (
                  <Skeleton inline rows={1} label="Launching agent" />
                ) : status === "failed" || status === "stopped" ? (
                  "Relaunch"
                ) : (
                  "Launch my DigiSelf"
                )}
              </button>
              <a
                href="#skills"
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-[#fbf4e7]/25 bg-[#fbf4e7]/10 px-5 text-sm font-semibold text-[#fbf4e7] transition-colors hover:bg-[#fbf4e7]/20"
              >
                <span>Review Skills First</span>
              </a>
            </div>
            {blocker ? <p className="text-xs text-[#fbf4e7]/75">{blocker}</p> : null}
            {state.error ? (
              <p role="alert" className="rounded-xl bg-[#f5cdd4] px-3 py-2 text-xs font-medium text-[#7a1e2e]">
                {state.error}
              </p>
            ) : null}
          </form>
        </div>
      )}
    </div>
  );
}

export function StatusBadge({ status }: { status: Status }) {
  const tone =
    status === "live"
      ? s.badgeDone
      : status === "failed"
        ? s.badgeFailed
        : status === "queued" || status === "provisioning"
          ? s.badgeWorking
          : "";
  return <span className={`${s.badge} ${tone}`}>{status}</span>;
}
