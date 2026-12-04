"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import s from "../willowbay.module.css";

type Job = {
  id: string; title: string; kind: "website" | "software"; filename: string;
  status: "queued" | "processing" | "ready" | "failed"; due_at: string; error: string | null;
};
const writeHeaders = { "x-digishelf-library": "1" };

async function requireSuccess(response: Response) {
  if (response.ok) return;
  const data = await response.json().catch(() => null);
  throw new Error(typeof data?.detail === "string" ? data.detail : "Couldn’t complete that request.");
}

function describe(job: Job) {
  if (job.status === "queued") return "Queued for " + new Date(job.due_at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  if (job.status === "failed") return job.error || "Packaging failed.";
  return job.status === "ready" ? "Ready" : "Packaging…";
}

export function TemplateLibrary() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [mode, setMode] = useState("paste");
  const [kind, setKind] = useState("website");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++version.current;
    try {
      const response = await fetch("/api/templates", { cache: "no-store" });
      await requireSuccess(response);
      const data: Job[] = await response.json();
      if (current === version.current) { setJobs(data); setLoadError(""); }
    } catch (error) {
      if (current === version.current) {
        setJobs(null);
        setLoadError(error instanceof Error ? error.message : "Couldn’t load packages.");
      }
    }
  }, []);
  useEffect(() => {
    const first = window.setTimeout(refresh, 0);
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 30000);
    window.addEventListener("focus", refresh);
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const file = values.get("file");
    const filename = mode === "file" && file instanceof File ? file.name
      : String(values.get("filename") || (kind === "website" ? "index.html" : "main.txt"));
    const body = mode === "file" && file instanceof File ? file : new Blob([String(values.get("code") || "")]);
    if (!body.size || body.size > 5 * 1024 * 1024) { setMessage("Add up to 5 MiB of source."); return; }
    setBusy(true); setMessage("");
    try {
      const query = new URLSearchParams({ kind, filename, title: String(values.get("title") || "") });
      const response = await fetch("/api/templates?" + query, { method: "POST", headers: writeHeaders, body });
      await requireSuccess(response);
      const job: Job = await response.json();
      form.reset();
      await refresh();
      setMessage(job.title + " · " + describe(job));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Couldn’t queue this project."); }
    finally { setBusy(false); }
  }

  async function remove(job: Job) {
    if (!window.confirm("Remove “" + job.title + "” from your library?")) return;
    setBusy(true); setMessage("");
    try {
      await requireSuccess(await fetch("/api/templates?id=" + job.id, { method: "DELETE", headers: writeHeaders }));
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Couldn’t remove the package."); }
    finally { setBusy(false); }
  }

  return <>
    <form onSubmit={submit} className={s.card}>
      <fieldset disabled={busy} className={s.form}>
        <div className={s.grid2}>
          <label className={s.label}><span id="package-type">Package type</span><select aria-labelledby="package-type" className={s.input} value={kind} onChange={event => setKind(event.target.value)}>
            <option value="website">Website template</option><option value="software">Software</option>
          </select></label>
          <label className={s.label}><span id="package-source">Source</span><select aria-labelledby="package-source" className={s.input} value={mode} onChange={event => setMode(event.target.value)}>
            <option value="paste">Paste code</option><option value="file">Upload file or ZIP</option>
          </select></label>
        </div>
        <label className={s.label}>Project name (optional)<input className={s.input} name="title" maxLength={100} /></label>
        {mode === "file" ? <label className={s.label}>Source file or project ZIP<input name="file" type="file" required /></label> : <>
          <label className={s.label}>Filename<input className={s.input} name="filename" maxLength={160} placeholder={kind === "website" ? "index.html" : "main.txt"} /></label>
          <label className={s.label}>Code<textarea className={s.input} name="code" rows={6} required spellCheck={false} /></label>
        </>}
        <p className={s.hint}>Up to 5 MiB. Private packages are built nightly between 00:00 and 04:00 UTC. You can close this tab.</p>
        <div><button className={s.primary} disabled={busy}>Queue package</button></div>
      </fieldset>
    </form>
    {message && <p role="status">{message}</p>}
    <section className={s.card}>
      <h2 className={s.stepTitle}>Your packages</h2>
      {loadError && <p role="alert">{loadError} <button type="button" className={s.textButton} onClick={refresh}>Retry</button></p>}
      {!loadError && !jobs && <p role="status">Loading packages…</p>}
      {jobs?.length === 0 && <p className={s.muted}>Your queued projects and downloads appear here.</p>}
      {jobs?.map(job => <article key={job.id} className={s.stack}>
        <h3 className={s.subhead}>{job.title}</h3>
        <p className={s.hint}>{job.kind === "website" ? "Website template" : "Software"} · {job.filename} · {describe(job)}</p>
        <div className={s.row}>
          {job.status === "ready" && <a className={s.secondary} href={"/api/templates?id=" + job.id} download>Download ZIP</a>}
          <button type="button" className={s.textButton} disabled={busy} onClick={() => remove(job)}>Remove</button>
        </div>
      </article>)}
    </section>
  </>;
}
