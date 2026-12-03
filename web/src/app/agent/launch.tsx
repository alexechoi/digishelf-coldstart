"use client";

import { Skeleton } from "@/components/skeleton";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { launchDigiSelf, type LaunchState } from "./actions";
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
    <div className={s.stack}>
      {status ? (
        <div className={`${s.row} ${s.small}`}>
          <StatusBadge status={status} />
          <span>{status === "live" && handle ? `@${handle} is live on the market.` : COPY[status]}</span>
          {detail ? <span className={`${s.muted} ${s.small}`} style={{ flexBasis: "100%" }}>{detail}</span> : null}
        </div>
      ) : null}
      {working || status === "live" ? null : (
        <form action={action} className={s.stack}>
          <div>
            <button type="submit" disabled={!canLaunch || pending} className={s.primary}>
              {pending ? <Skeleton inline rows={1} label="Launching agent" /> : status === "failed" || status === "stopped" ? "Relaunch" : "Launch my DigiSelf"}
            </button>
          </div>
          {blocker ? <p className={`${s.muted} ${s.small}`}>{blocker}</p> : null}
          {state.error ? (
            <p role="alert" className={s.error}>
              {state.error}
            </p>
          ) : null}
        </form>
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
