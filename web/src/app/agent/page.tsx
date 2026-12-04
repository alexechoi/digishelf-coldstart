import { Skeleton } from "@/components/skeleton";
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
import { PaymentControls } from "./payment-controls";
import { agentStats } from "@/lib/market";
import { StepTabs, type Tab } from "./tabs";
import characters from "../../../public/willowbay/characters.json";
import w from "../willowbay.module.css";
import a from "./agent.module.css";

export const metadata: Metadata = { title: "Your DigiSelf · DigiShelf" };

export default function AgentPage({ searchParams }: PageProps<"/agent">) {
  return (
    <main className={w.page}>
      <div className={a.inner}>
        <Suspense fallback={<Skeleton />}>
          <Agent searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Agent({ searchParams }: Pick<PageProps<"/agent">, "searchParams">) {
  const { character, setup } = await searchParams;
  const selected = Object.entries(characters).find(([handle]) => handle === character);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(selected ? `/login?next=${encodeURIComponent(`/agent?character=${selected[0]}`)}` : "/login?next=/agent");

  const [{ data: digiself }, { data: uploads }] = await Promise.all([
    supabase
      .from("digiselves")
      .select("handle, display_name, bio, sells, buys, status, status_detail, market_handle")
      .maybeSingle(),
    supabase.from("session_uploads").select("file_count, format").eq("status", "uploaded"),
  ]);
  if (!digiself || (digiself.status === "draft" && setup !== "1")) redirect("/wallet");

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
  const { data: { session } } = await supabase.auth.getSession();
  const stats = status === "live" && marketHandle ? await agentStats(marketHandle, session?.access_token) : null;

  const live = status === "live";
  const settingUp = status === "draft" && setup === "1";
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
            character={selected ? { handle: selected[0], name: selected[1].name } : undefined}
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
        <div className={a.split} id="sessions">
          <div className={w.stack}>
            <h3 className={w.subhead}>Upload sessions</h3>
            <p className={`${w.muted} ${w.small}`}>Your session logs go to private storage for your DigiSelf.</p>
            <BrowserUpload />
            <details className={a.more}>
              <summary>Upload from your terminal</summary>
              <p className={`${w.muted} ${w.small}`}>
                The command finds Claude Code and Codex session logs, shows what it will send, and asks before uploading.
              </p>
              <UploadCommand origin={origin} />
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
    tabs.push({ id: "earnings", n: 4, label: "Budget", done: funded, content: <TopUp key={`${user.id}:${marketHandle}`} accountId={user.id} handle={marketHandle} stats={stats} /> });
    if (stats?.wallet_mode === "test") {
      tabs.push({ id: "payments", n: 5, label: "Payments", done: true, content: <PaymentControls key={`${user.id}:${marketHandle}`} accountId={user.id} handle={marketHandle} /> });
    }
  }
  const initial = settingUp ? "sessions" : selected ? "profile" : live ? "earnings" : (tabs.find((t) => !t.done)?.id ?? "profile");
  const orderedTabs = settingUp ? [...tabs.slice(1), tabs[0]].map((tab, index) => ({ ...tab, n: index + 1 })) : tabs;

  return (
    <>
      <header className={a.hero}>
        <div className={a.heroText}>
          <h1 className={w.title}>
            {digiself ? digiself.display_name : "Create your DigiSelf"}
            {status ? <StatusBadge status={status} /> : null}
          </h1>
          <p className={a.lede}>{marketHandle ? `@${marketHandle} · ` : ""}{sessions} {sessions === 1 ? "session" : "sessions"}</p>
        </div>
      </header>

      <StepTabs tabs={orderedTabs} initial={initial} terminalUploaded={terminalUploaded} watchForTerminal={steps.profile && !steps.sessions} />
    </>
  );
}
