"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { launchDigiSelf, type LaunchState } from "./actions";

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
    <div className="flex flex-col gap-3">
      {status ? (
        <p className="text-sm">
          <StatusBadge status={status} /> {status === "live" && handle ? `@${handle} is live on the market.` : COPY[status]}
          {detail ? <span className="block pt-1 text-zinc-600 dark:text-zinc-400">{detail}</span> : null}
        </p>
      ) : null}
      {working || status === "live" ? null : (
        <form action={action} className="flex flex-col gap-2">
          <button
            type="submit"
            disabled={!canLaunch || pending}
            className="self-start rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {pending ? "Launching…" : status === "failed" || status === "stopped" ? "Relaunch" : "Launch my DigiSelf"}
          </button>
          {blocker ? <p className="text-sm text-zinc-500">{blocker}</p> : null}
          {state.error ? (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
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
      ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300"
      : status === "failed"
        ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
        : status === "queued" || status === "provisioning"
          ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
          : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{status}</span>;
}
