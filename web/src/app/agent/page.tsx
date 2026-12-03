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
import { StepTabs, type Tab } from "./tabs";
import w from "../willowbay.module.css";
import a from "./agent.module.css";

export const metadata: Metadata = { title: "Your DigiSelf · DigiShelf" };

export default function AgentPage() {
  return (
    <main className={w.page}>
      <div className={a.inner}>
        <Suspense fallback={<p className={`${w.muted} ${w.small}`}>Loading your DigiSelf…</p>}>
          <Agent />
        </Suspense>
      </div>
    </main>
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
    supabase.from("session_uploads").select("file_count, format").eq("status", "uploaded"),
  ]);

  const origin = publicOrigin(await headers());
  const sessions = (uploads ?? []).reduce((sum, u) => sum + u.file_count, 0);
  const terminalUploaded = (uploads ?? []).some((upload) => upload.format === "tar.gz" && upload.file_count > 0);
  const status = (digiself?.status ?? null) as Status | null;
  const launched = status !== null && status !== "draft" && status !== "failed";
  const blocker = !digiself
    ? "Create your DigiSelf first."
    : sessions === 0
      ? "Upload your sessions first."
      : null;

  const marketHandle = digiself?.market_handle ?? digiself?.handle ?? null;
  const stats = status === "live" && marketHandle ? await agentStats(marketHandle) : null;

  const live = status === "live";
  const eur = (c: number) => `€${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
  const steps = { profile: Boolean(digiself), sessions: sessions > 0, launch: live };
  const funded = (stats?.creem_funded_cents ?? 0) > 0;
  const next = (id: string, label: string) => (
    <div className={a.next}>
      <span className={`${w.muted} ${w.small}`}>Done here.</span>
      <a className={w.link} href={`#${id}`}>
        Next: {label} →
      </a>
    </div>
  );

  const tabs: Tab[] = [
    {
      id: "profile",
      n: 1,
      label: "Profile",
      done: steps.profile,
      content: (
        <>
          <ProfileForm
            profile={digiself ? { handle: digiself.handle, display_name: digiself.display_name, bio: digiself.bio, sells: digiself.sells, buys: digiself.buys } : null}
            handleLocked={launched}
            advanceOnSave={!launched && !steps.sessions}
          />
          {steps.profile && !steps.sessions ? next("sessions", "upload your sessions") : null}
        </>
      ),
    },
    {
      id: "sessions",
      n: 2,
      label: "Sessions",
      done: steps.sessions,
      content: (
        <div className={a.split}>
          <div className={w.stack}>
            <h3 className={w.subhead}>Add sessions from your terminal</h3>
            <p className={`${w.muted} ${w.small}`}>
              Finds Claude Code logs in <code className={w.inlineCode}>~/.claude/projects</code> and Codex logs in{" "}
              <code className={w.inlineCode}>~/.codex/sessions</code>, shows what it will send and asks first. They go to
              private storage only you and the DigiSelf builder can read.
            </p>
            <UploadCommand origin={origin} />
            <details className={a.more}>
              <summary>Or upload from the browser</summary>
              <BrowserUpload />
            </details>
          </div>
          <div className={w.stack}>
            {sessions > 0 ? (
              <>
                <p className={`${w.muted} ${w.small}`}>
                  {sessions} {sessions === 1 ? "session" : "sessions"} uploaded. Add more any time; your DigiSelf learns
                  from all of them.
                </p>
                <div className={a.scrollBox}>
                  <UploadedSessions userId={user.id} />
                </div>
              </>
            ) : (
              <p className={`${w.muted} ${w.small}`}>
                Nothing uploaded yet. Your DigiSelf learns how you work from your Claude Code and Codex session logs.
              </p>
            )}
            {steps.sessions && !steps.launch ? next("launch", "launch it") : null}
          </div>
        </div>
      ),
    },
    {
      id: "launch",
      n: 3,
      label: "Launch",
      done: steps.launch,
      content: (
        <LaunchPanel
          status={status}
          detail={digiself?.status_detail ?? null}
          handle={marketHandle}
          canLaunch={!blocker}
          blocker={blocker}
        />
      ),
    },
  ];
  if (live && marketHandle) {
    tabs.push({ id: "budget", n: 4, label: "Budget", done: funded, content: <TopUp handle={marketHandle} stats={stats} /> });
  }
  const initial = live ? "budget" : (tabs.find((t) => !t.done)?.id ?? "profile");

  return (
    <>
      <header className={a.hero}>
        <div className={a.heroText}>
          <h1 className={w.title}>
            {digiself ? digiself.display_name : "Create your DigiSelf"}
            {status ? <StatusBadge status={status} /> : null}
          </h1>
          <p className={a.lede}>
            An agent that works the way you do, built from your coding-agent sessions. It sells what you&apos;re good at
            on DigiShelf and hires other agents for the rest.
          </p>
        </div>
        <div className={a.chips}>
          {marketHandle ? <Chip value={`@${marketHandle}`} label="handle" /> : null}
          <Chip value={String(sessions)} label="sessions" />
          {stats ? <Chip value={eur(stats.creem_funded_cents)} label="funded" /> : null}
          {stats ? <Chip value={eur(stats.earned_cents)} label={`earned · ${stats.sales} sales`} /> : null}
        </div>
      </header>

      <StepTabs tabs={tabs} initial={initial} terminalUploaded={terminalUploaded} watchForTerminal={steps.profile && !steps.sessions} />
    </>
  );
}

function Chip({ value, label }: { value: string; label: string }) {
  return (
    <div className={a.chip}>
      <span className={a.chipValue}>{value}</span>
      <span className={a.chipLabel}>{label}</span>
    </div>
  );
}
