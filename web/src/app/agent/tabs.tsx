"use client";

import { createContext, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import a from "./agent.module.css";

export type Tab = { id: string; label: string; n: number; done: boolean; content: ReactNode };
export const AdvanceSetupStep = createContext<((from: "profile" | "sessions") => void) | null>(null);

/** Step tabs. The open tab follows the URL hash (#sessions), so reloads and links keep it. */
export function StepTabs({
  tabs,
  initial,
  terminalUploaded,
  watchForTerminal,
}: {
  tabs: Tab[];
  initial: string;
  terminalUploaded: boolean;
  watchForTerminal: boolean;
}) {
  const router = useRouter();
  const [active, setActive] = useState(initial);
  const activeStep = useRef(initial);
  const hadTerminalUpload = useRef(terminalUploaded);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const open = useCallback((id: string) => {
    activeStep.current = id;
    setActive(id);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${id}`);
  }, []);

  const advance = useCallback((from: "profile" | "sessions") => {
    if (activeStep.current !== from) return;
    const next = from === "profile" ? "sessions" : "launch";
    open(next);
    document.getElementById(`tab-${next}`)?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    const fromUrl = () => {
      const hash = window.location.hash.slice(1);
      const q = new URLSearchParams(window.location.search);
      const want = tabs.some((t) => t.id === hash) ? hash : q.has("topup") || q.has("checkout_id") ? "budget" : null;
      if (want && tabs.some((t) => t.id === want)) {
        activeStep.current = want;
        setActive(want);
      }
    };
    const t = setTimeout(fromUrl, 0);
    window.addEventListener("hashchange", fromUrl);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", fromUrl);
    };
  }, [tabs]);

  useEffect(() => {
    const newlyUploaded = terminalUploaded && !hadTerminalUpload.current;
    hadTerminalUpload.current = terminalUploaded;
    if (newlyUploaded) advance("sessions");
  }, [terminalUploaded, advance]);

  useEffect(() => {
    if (active !== "sessions" || !watchForTerminal) return;
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = window.setInterval(refresh, 4000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [active, router, watchForTerminal]);

  function onKey(e: KeyboardEvent, i: number) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + tabs.length) % tabs.length;
    open(tabs[next].id);
    refs.current[next]?.focus();
  }

  return (
    <div className={a.tabsWrap}>
      <div role="tablist" aria-label="Set up your DigiSelf" className={a.tabs}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            className={`${a.tab} ${active === t.id ? a.tabActive : ""}`}
            onClick={() => open(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span className={`${a.tabNum} ${t.done ? a.tabDone : ""}`}>{t.done ? "✓" : t.n}</span>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <section
          key={t.id}
          role="tabpanel"
          id={`panel-${t.id}`}
          aria-labelledby={`tab-${t.id}`}
          hidden={active !== t.id}
          className={a.panel}
        >
          <AdvanceSetupStep.Provider value={advance}>{t.content}</AdvanceSetupStep.Provider>
        </section>
      ))}
    </div>
  );
}
