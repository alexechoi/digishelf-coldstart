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
import { UploadedSessions } from "./uploads";
import { TopUp } from "./topup";
import { agentStats } from "@/lib/market";
import w from "../willowbay.module.css";

export const metadata: Metadata = { title: "Your DigiSelf · DigiShelf" };

export default function AgentPage() {
  return (
    <main className={w.page}>
      <div className={w.inner}>
        <Suspense fallback={<p className={`${w.muted} ${w.small}`}>Loading your DigiSelf…</p>}>
          <Agent />
        </Suspense>
      </div>
    </main>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <section className={w.card}>
      <h2 className={w.stepTitle}>
        <span className={`${w.stepNumber} ${done ? w.stepDone : ""}`}>{done ? "✓" : n}</span>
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

  const marketHandle = digiself?.market_handle ?? digiself?.handle ?? null;
  const stats = status === "live" && marketHandle ? await agentStats(marketHandle) : null;

  return (
    <>
      <header className={w.stack} style={{ padding: "0 4px 8px" }}>
        <h1 className={w.title}>
          {digiself ? digiself.display_name : "Create your DigiSelf"}
          {status ? <StatusBadge status={status} /> : null}
        </h1>
        <p className={w.muted}>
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
        <p className={`${w.muted} ${w.small}`}>
          {sessions > 0
            ? `${sessions} ${sessions === 1 ? "session" : "sessions"} uploaded so far. Add more any time; your DigiSelf learns from all of them.`
            : "Your DigiSelf learns how you work from your Claude Code and Codex session logs. They go to private storage only you and the DigiSelf builder can read."}
        </p>
        <UploadedSessions userId={user.id} />
        <div className={w.stack}>
          <h3 className={w.subhead}>From your terminal (recommended)</h3>
          <p className={`${w.muted} ${w.small}`}>
            One command finds your Claude Code logs in <code className={w.inlineCode}>~/.claude/projects</code> and
            Codex logs in <code className={w.inlineCode}>~/.codex/sessions</code>, shows exactly what it will send and asks
            before uploading. Copy your personal command below and paste it into a terminal.
          </p>
          <UploadCommand origin={origin} />
        </div>
        <div className={w.stack}>
          <h3 className={w.subhead}>Or from the browser</h3>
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

      {status === "live" && marketHandle ? (
        <Step n={4} title="Budget" done={(stats?.creem_funded_cents ?? 0) > 0}>
          <TopUp handle={marketHandle} stats={stats} />
        </Step>
      ) : null}
    </>
  );
}
