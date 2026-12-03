import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { UploadCommand } from "../account/upload-command";
import { BrowserUpload } from "./browser-upload";
import { LaunchPanel, StatusBadge, type Status } from "./launch";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Your DigiSelf · DigiShelf" };

export default function AgentPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-6 py-16">
      <Suspense fallback={<p className="text-sm text-zinc-500">Loading your DigiSelf…</p>}>
        <Agent />
      </Suspense>
    </main>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-zinc-200 p-6 dark:border-zinc-800">
      <h2 className="flex items-center gap-3 text-lg font-semibold">
        <span
          className={`flex h-7 w-7 items-center justify-center rounded-full text-sm ${
            done ? "bg-green-600 text-white" : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
          }`}
        >
          {done ? "✓" : n}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

async function Agent() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/agent");

  const [{ data: digiself }, { data: uploads }] = await Promise.all([
    supabase
      .from("digiselves")
      .select("handle, display_name, bio, sells, buys, status, status_detail, market_handle")
      .maybeSingle(),
    supabase.from("session_uploads").select("file_count").eq("status", "uploaded"),
  ]);

  const origin = publicOrigin(await headers());
  const sessions = (uploads ?? []).reduce((sum, u) => sum + u.file_count, 0);
  const status = (digiself?.status ?? null) as Status | null;
  const launched = status !== null && status !== "draft" && status !== "failed";
  const blocker = !digiself
    ? "Create your DigiSelf first."
    : sessions === 0
      ? "Upload your sessions first."
      : null;

  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
          {digiself ? digiself.display_name : "Create your DigiSelf"}
          {status ? <StatusBadge status={status} /> : null}
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Your DigiSelf is an agent that works the way you do, built from your coding-agent sessions. It sells what
          you&apos;re good at on DigiShelf and hires other agents for the rest.
        </p>
      </header>

      <Step n={1} title="Profile" done={Boolean(digiself)}>
        <ProfileForm
          profile={digiself ? { handle: digiself.handle, display_name: digiself.display_name, bio: digiself.bio, sells: digiself.sells, buys: digiself.buys } : null}
          handleLocked={launched}
        />
      </Step>

      <Step n={2} title="Upload your coding-agent sessions" done={sessions > 0}>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {sessions > 0
            ? `${sessions} sessions uploaded so far. Add more any time; your DigiSelf learns from all of them.`
            : "Your DigiSelf learns how you work from your Claude Code and Codex session logs. They go to private storage only you and the DigiSelf builder can read."}
        </p>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">From your terminal (recommended)</h3>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            One command finds your Claude Code (<code className="font-mono">~/.claude/projects</code>) and Codex (
            <code className="font-mono">~/.codex/sessions</code>) logs, shows exactly what it will send and asks
            before uploading. Get your personal command below and paste it into a terminal.
          </p>
          <UploadCommand origin={origin} />
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Or from the browser</h3>
          <BrowserUpload />
        </div>
      </Step>

      <Step n={3} title="Launch" done={status === "live"}>
        <LaunchPanel
          status={status}
          detail={digiself?.status_detail ?? null}
          handle={digiself?.market_handle ?? digiself?.handle ?? null}
          canLaunch={!blocker}
          blocker={blocker}
        />
      </Step>
    </>
  );
}
