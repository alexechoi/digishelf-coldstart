import { Skeleton } from "@/components/skeleton";
import { groupOf, readManifest, type ManifestFile } from "@/lib/session-manifest";
import { createClient } from "@/lib/supabase/server";
import { IndexUpload } from "./index-upload";
import w from "../willowbay.module.css";

type Upload = {
  id: string;
  source: string;
  format: string;
  file_count: number;
  bytes: number;
  status: string;
  created_at: string;
};

const SOURCE: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };
const mb = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const day = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function groups(source: string, files: ManifestFile[]) {
  const map = new Map<string, ManifestFile[]>();
  for (const f of files) {
    const g = groupOf(source, f.path);
    map.set(g, [...(map.get(g) ?? []), f]);
  }
  return [...map.entries()]
    .map(([name, fs]) => ({
      name,
      files: fs.sort((a, b) => (b.mtime ?? "").localeCompare(a.mtime ?? "")),
      bytes: fs.reduce((s, f) => s + f.bytes, 0),
      newest: fs.reduce((m, f) => ((f.mtime ?? "") > m ? (f.mtime ?? "") : m), ""),
    }))
    .sort((a, b) => b.files.length - a.files.length);
}

/** Everything the user has uploaded, newest first, with the projects and sessions inside each upload. */
export async function UploadedSessions({ userId }: { userId: string }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("session_uploads")
    .select("id, source, format, file_count, bytes, status, created_at")
    .order("created_at", { ascending: false })
    .limit(20);
  const uploads = (data ?? []) as Upload[];
  if (!uploads.length) return null;
  const manifests = await Promise.all(uploads.map((u) => (u.status === "uploaded" ? readManifest(supabase, userId, u.id) : null)));

  return (
    <div className={w.stack}>
      <h3 className={w.subhead}>What you&apos;ve uploaded</h3>
      <div className={w.list}>
        {uploads.map((u, i) => {
          const m = manifests[i];
          const gs = m ? groups(u.source, m.files) : [];
          return (
            <details key={u.id} className={w.upload}>
              <summary className={w.uploadSummary}>
                <span className={w.uploadTitle}>
                  <strong>{SOURCE[u.source] ?? u.source}</strong> · {plural(u.file_count, "session")} · {mb(u.bytes)}
                  {gs.length ? ` · ${plural(gs.length, u.source === "codex" ? "day" : "project")}` : ""}
                </span>
                <span className={w.agentMeta}>
                  <span>{u.format === "files" ? "from the browser" : "from the terminal"}</span>
                  <span>{when(u.created_at)}</span>
                  <span className={`${w.badge} ${u.status === "uploaded" ? w.badgeDone : u.status === "failed" ? w.badgeFailed : w.badgeWorking}`}>
                    {u.status}
                  </span>
                </span>
              </summary>
              <div className={w.uploadBody}>
                {u.status !== "uploaded" ? (
                  <p className={`${w.muted} ${w.small}`}>
                    {u.status === "failed" ? "This upload didn't finish; nothing from it is used." : <Skeleton inline rows={1} label="Uploading" />}
                  </p>
                ) : !m ? (
                  <IndexUpload uploadId={u.id} />
                ) : (
                  gs.map((g) => (
                    <details key={g.name} className={w.group}>
                      <summary className={w.groupSummary}>
                        <span className={w.mono}>{g.name}</span>
                        <span className={w.agentMeta}>
                          <span>{plural(g.files.length, "session")}</span>
                          <span>{mb(g.bytes)}</span>
                          {g.newest ? <span>latest {day(g.newest)}</span> : null}
                        </span>
                      </summary>
                      <ul className={w.fileList}>
                        {g.files.slice(0, 300).map((f) => (
                          <li key={f.path}>
                            <span className={w.mono}>{f.path.split("/").slice(-1)[0]}</span>
                            <span className={w.muted}>
                              {mb(f.bytes)}
                              {f.mtime ? ` · ${day(f.mtime)}` : ""}
                            </span>
                          </li>
                        ))}
                        {g.files.length > 300 ? <li className={w.muted}>…and {g.files.length - 300} more</li> : null}
                      </ul>
                    </details>
                  ))
                )}
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}
