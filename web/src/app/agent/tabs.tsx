"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import a from "./agent.module.css";

export type Tab = { id: string; label: string; n: number; done: boolean; content: ReactNode };

/** Step tabs. The open tab follows the URL hash (#sessions), so reloads and links keep it. */
export function StepTabs({ tabs, initial }: { tabs: Tab[]; initial: string }) {
  const [active, setActive] = useState(initial);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const fromUrl = () => {
      const hash = window.location.hash.slice(1);
      const q = new URLSearchParams(window.location.search);
      const want = tabs.some((t) => t.id === hash) ? hash : q.has("topup") || q.has("checkout_id") ? "budget" : null;
      if (want && tabs.some((t) => t.id === want)) setActive(want);
    };
    const t = setTimeout(fromUrl, 0);
    window.addEventListener("hashchange", fromUrl);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", fromUrl);
    };
  }, [tabs]);

  function open(id: string) {
    setActive(id);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${id}`);
  }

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
          {t.content}
        </section>
      ))}
    </div>
  );
}
