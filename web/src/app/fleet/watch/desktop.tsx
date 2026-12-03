"use client";
import { useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";
import { connectDesktop } from "./actions";
import s from "./watch.module.css";

export function Desktop({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const target = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("Connecting");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let closed = false;
    let rfb: RFB | undefined;
    async function start() {
      try {
        const [endpoint, { default: Client }] = await Promise.all([connectDesktop(id), import("@novnc/novnc")]);
        if (closed || !target.current) return;
        if (!endpoint) { setStatus("Access unavailable"); return; }
        rfb = new Client(target.current, endpoint);
        rfb.viewOnly = true;
        rfb.scaleViewport = true;
        rfb.focusOnClick = false;
        rfb.addEventListener("connect", () => { if (!closed) setStatus("Live"); });
        rfb.addEventListener("disconnect", () => { if (!closed) setStatus("Disconnected"); });
        rfb.addEventListener("credentialsrequired", () => { rfb?.disconnect(); });
      } catch { if (!closed) setStatus("Connection failed"); }
    }
    void start();
    return () => { closed = true; rfb?.disconnect(); };
  }, [id, attempt]);
  return <article className={s.desktop}>
    <header><strong>{name}</strong><span role="status">{status}</span>
      <button onClick={onClose} aria-label={`Close ${name} desktop`}>Close</button></header>
    <div className={s.screen} ref={target} />
    {!["Connecting", "Live"].includes(status) && <button onClick={() => { setStatus("Connecting"); setAttempt(attempt + 1); }}>Reconnect</button>}
  </article>;
}
