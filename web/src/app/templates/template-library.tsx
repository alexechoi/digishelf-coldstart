"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import s from "../willowbay.module.css";

type Rule = { id: string; when: string; inspect: string; if_unsupported: string; if_supported: string; if_ambiguous: string; rationale: string };
type Upload = { id: string; source: string; created_at: string; file_count: number };
type Job = {
  id: string; title: string; kind: "website" | "software" | "workflow" | "session"; filename: string;
  status: "queued" | "processing" | "ready" | "failed"; due_at: string; error: string | null;
  rules: Rule[]; listing_id: string | null; files_examined: number | null;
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

function ProductReview({ job, handle, refresh }: { job: Job; handle: string | null; refresh: () => Promise<void> }) {
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  if (job.listing_id) return <a className={s.link} href={"/willowbay/index.html#listings/live/" + job.listing_id}>View product in DigiListings</a>;
  if (!job.rules?.length) return <p className={s.hint}>{job.files_examined == null ? "Skill extraction is queued." : "No reusable steps found. Try a prompt or notes describing how you do the work."}</p>;

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const rule_ids = data.getAll("rule");
    if (!rule_ids.length) { setError("Select at least one procedure."); return; }
    setPublishing(true); setError("");
    try {
      const response = await fetch("/api/templates?publish=1&id=" + job.id, {
        method: "POST", headers: { ...writeHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ handle, title: String(data.get("title")).trim(), description: String(data.get("description")).trim(),
          price_cents: Math.round(Number(data.get("price")) * 100), rule_ids, include_source: data.has("include_source") }),
      });
      await requireSuccess(response);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn’t publish this skill."); }
    finally { setPublishing(false); }
  }
  return <details>
    <summary className={s.link}>Review skill · {job.rules.length} {job.rules.length === 1 ? "procedure" : "procedures"}</summary>
    <form className={s.form} onSubmit={publish}>
      {job.rules.map(rule => <div key={rule.id}>
        <label><input type="checkbox" name="rule" value={rule.id} defaultChecked /> {rule.inspect}</label>
        <details className={s.hint}><summary>When and how to apply</summary>
          <p>{rule.when}. {rule.if_supported} {rule.if_unsupported} {rule.if_ambiguous} {rule.rationale}</p>
        </details>
      </div>)}
      <label className={s.label}>Public product name<input className={s.input} name="title" minLength={3} maxLength={100} required /></label>
      <label className={s.label}>What the buyer gets<input className={s.input} name="description" minLength={5} maxLength={500} required /></label>
      <label className={s.label}>Seller ask per use (€)<input className={s.input} type="number" name="price" min="0.01" max="10000" step="0.01" required /></label>
      {(job.kind === "website" || job.kind === "software") && <label><input type="checkbox" name="include_source" /> Include the complete downloadable project ZIP for buyers</label>}
      {handle ? <div><button disabled={publishing} className={s.primary}>Publish one-use skill</button></div>
        : <a className={s.link} href="/agent">Set up your DigiSelf to publish</a>}
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

export function TemplateLibrary({ handle, uploads }: { handle: string | null; uploads: Upload[] }) {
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
    const savedSession = kind === "workflow" && mode === "session";
    const filename = savedSession ? "session.txt" : mode === "file" && file instanceof File ? file.name
      : String(values.get("filename") || (kind === "website" ? "index.html" : kind === "workflow" ? "notes.txt" : "main.txt"));
    const body = savedSession ? new Blob([String(values.get("session") || "")]) : mode === "file" && file instanceof File ? file : new Blob([String(values.get("code") || "")]);
    if (!body.size || body.size > 5 * 1024 * 1024) { setMessage("Add up to 5 MiB of source."); return; }
    setBusy(true); setMessage("");
    try {
      const query = new URLSearchParams({ kind: savedSession ? "session" : kind, filename, title: String(values.get("title") || "") });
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
    if (!window.confirm(job.listing_id ? "Remove this submission and stop new sales? Existing purchases keep their access." : "Remove “" + job.title + "” from your library?")) return;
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
          <label className={s.label}><span id="package-type">Package type</span><select aria-labelledby="package-type" className={s.input} value={kind} onChange={event => { setKind(event.target.value); if (mode === "session") setMode("paste"); }}>
            <option value="website">Website template</option><option value="software">Software</option><option value="workflow">Transcripts, prompts or mixed sources</option>
          </select></label>
          <label className={s.label}><span id="package-source">Source</span><select aria-labelledby="package-source" className={s.input} value={mode} onChange={event => setMode(event.target.value)}>
            <option value="paste">{kind === "workflow" ? "Paste text" : "Paste code"}</option><option value="file">Upload file or ZIP</option>
            {kind === "workflow" && uploads.length > 0 && <option value="session">Use a saved session upload</option>}
          </select></label>
        </div>
        <label className={s.label}>Project name (optional)<input className={s.input} name="title" maxLength={100} /></label>
        {mode === "session" ? <label className={s.label}>Session upload<select className={s.input} name="session" required defaultValue="">
          <option value="" disabled>Choose an upload</option>
          {uploads.map(upload => <option key={upload.id} value={upload.id}>{upload.source} · {upload.created_at.slice(0, 10)} · {upload.file_count} files</option>)}
        </select></label> : mode === "file" ? <label className={s.label}>Source file or project ZIP<input name="file" type="file" required /></label> : <>
          <label className={s.label}>Filename<input className={s.input} name="filename" maxLength={160} placeholder={kind === "website" ? "index.html" : kind === "workflow" ? "notes.txt" : "main.txt"} /></label>
          <label className={s.label}>{kind === "workflow" ? "Prompt or transcript" : "Code"}<textarea className={s.input} name="code" rows={6} required spellCheck={false} /></label>
        </>}
        <p className={s.hint}>Uploads up to 5 MiB. Private drafts are prepared overnight, 00:00–04:00 UTC. Choose what to sell when yours is ready.</p>
        <div><button className={s.primary} disabled={busy}>{kind === "workflow" ? "Queue skill extraction" : "Queue package"}</button></div>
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
        <p className={s.hint}>{job.kind === "website" ? "Website template" : job.kind === "software" ? "Software" : "Workflow"} · {job.filename} · {describe(job)}</p>
        {job.status === "ready" && <ProductReview job={job} handle={handle} refresh={refresh} />}
        <div className={s.row}>
          {job.status === "ready" && (job.kind === "website" || job.kind === "software") && <a className={s.secondary} href={"/api/templates?id=" + job.id} download>Download ZIP</a>}
          <button type="button" className={s.textButton} disabled={busy} onClick={() => remove(job)}>Remove</button>
        </div>
      </article>)}
    </section>
  </>;
}
