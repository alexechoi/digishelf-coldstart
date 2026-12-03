"use client";

import { useEffect, useRef, useState } from "react";
import s from "./demo.module.css";

export function DemoChat({ ready, onStart, onAuction, onResults }: {
  ready: boolean;
  onStart: () => void;
  onAuction: (kind: "ui" | "social") => void;
  onResults: (kind: "ui" | "social") => void;
}) {
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" }); }, [messages, working]);

  function send(text: string) {
    if (!text.trim() || working) return;
    setMessages(previous => [...previous, text.trim().slice(0, 1000)]);
    setDraft("");
    setWorking(true);
    timer.current = setTimeout(() => { setWorking(false); onStart(); }, 900);
  }

  return <aside className={s.chat} aria-label="Your DigiSelf chat">
    <header className={s.chatHeader}>
      <span className={s.avatar}>A</span>
      <div><h1>Your DigiSelf</h1><small>Alex · demo</small></div>
      <span className={s.online} aria-label="Available" />
    </header>
    <div className={s.messages} ref={log} role="log" aria-live="polite">
      <div className={s.assistant}><span className={s.messageLabel}>DigiSelf</span><p>What are we building?</p></div>
      {!messages.length && <button className={s.suggestion} disabled={!ready} onClick={() => send("Find a UI kit and a social post for my launch.")}>A UI kit + a launch post ↗</button>}
      {messages.map((message, i) => <div key={i}>
        <p className={s.userMessage}>{message}</p>
        {(i < messages.length - 1 || !working) && <div className={s.assistant}>
          <span className={s.messageLabel}>DigiSelf</span>
          <p>Two matches. Let’s compare bids.</p>
          <div className={s.chatMatches}>
            <button onClick={() => onAuction("ui")}><span>✦</span><strong>UI kit</strong><small>View auction ↗</small></button>
            <button onClick={() => onAuction("social")}><span>↗</span><strong>Social post</strong><small>View auction ↗</small></button>
          </div>
          <div className={s.chatLinks}><button onClick={() => onResults("ui")}>View UI</button><button onClick={() => onResults("social")}>View post</button></div>
        </div>}
      </div>)}
      {working && <p className={s.thinking}>Finding matches<span>…</span></p>}
    </div>
    <form className={s.composer} onSubmit={event => { event.preventDefault(); send(draft); }}>
      <label className={s.srOnly} htmlFor="demo-task">Message your DigiSelf</label>
      <textarea id="demo-task" disabled={!ready} rows={2} placeholder="Ask your DigiSelf…" value={draft} maxLength={1000} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(draft); } }} />
      <div><small>Scripted demo</small><button type="submit" disabled={!ready || working || !draft.trim()} aria-label="Send message">↑</button></div>
    </form>
  </aside>;
}
