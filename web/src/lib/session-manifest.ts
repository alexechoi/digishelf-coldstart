import "server-only";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What a session upload contains, stored next to it in the `sessions` bucket as
 * `<user_id>/<upload_id>.manifest.json` (outside the upload's own object/prefix, so the persona
 * builder never mistakes it for a session). Written by the CLI complete call, the browser upload
 * start, or, for older uploads, by reading the archive's tar headers once.
 */
export type ManifestFile = { path: string; bytes: number; mtime?: string };
export type Manifest = { version: 1; upload_id: string; source: string; files: ManifestFile[] };

export const MAX_MANIFEST_FILES = 5000;

export const manifestPath = (userId: string, uploadId: string) => `${userId}/${uploadId}.manifest.json`;

/** Validates untrusted manifest input (from the CLI or browser); returns null if unusable. */
export function cleanFiles(input: unknown): ManifestFile[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MANIFEST_FILES) return null;
  const out: ManifestFile[] = [];
  for (const f of input as Record<string, unknown>[]) {
    const path = typeof f?.path === "string" ? f.path.replace(/^\.\//, "").slice(0, 500) : "";
    const bytes = Number(f?.bytes);
    if (!path || !Number.isFinite(bytes) || bytes < 0) return null;
    const m = f.mtime;
    const mtime =
      typeof m === "number" && Number.isFinite(m)
        ? new Date((m < 1e12 ? m * 1000 : m)).toISOString()
        : typeof m === "string" && !Number.isNaN(Date.parse(m))
          ? new Date(m).toISOString()
          : undefined;
    out.push(mtime ? { path, bytes, mtime } : { path, bytes });
  }
  return out;
}

export async function writeManifest(admin: SupabaseClient, userId: string, uploadId: string, source: string, files: ManifestFile[]) {
  const manifest: Manifest = { version: 1, upload_id: uploadId, source, files };
  const { error } = await admin.storage
    .from("sessions")
    .upload(manifestPath(userId, uploadId), JSON.stringify(manifest), { contentType: "application/octet-stream", upsert: true });
  if (error) throw new Error(`could not save manifest: ${error.message}`);
}

/** Reads manifests the caller can see (RLS limits a user client to their own folder). */
export async function readManifest(client: SupabaseClient, userId: string, uploadId: string): Promise<Manifest | null> {
  const { data, error } = await client.storage.from("sessions").download(manifestPath(userId, uploadId));
  if (error || !data) return null;
  try {
    return JSON.parse(await data.text()) as Manifest;
  } catch {
    return null;
  }
}

/** Lists the .jsonl entries of a .tar.gz upload by streaming its tar headers (file bodies are skipped). */
export async function filesFromArchive(admin: SupabaseClient, storagePath: string): Promise<ManifestFile[]> {
  const { data, error } = await admin.storage.from("sessions").download(storagePath);
  if (error || !data) throw new Error("archive not found");
  const stream = Readable.fromWeb(data.stream() as import("node:stream/web").ReadableStream).pipe(createGunzip());

  const files: ManifestFile[] = [];
  let buf: Buffer = Buffer.alloc(0);
  let skip = 0; // bytes of entry body (plus padding) still to drop
  let collect: { kind: "pax" | "longname"; left: number; pad: number; chunks: Buffer[] } | null = null;
  let pending: { path?: string; mtime?: number } = {};

  const str = (b: Buffer) => b.toString("utf8").replace(/\0[\s\S]*$/, "");
  const oct = (b: Buffer) => {
    if (b[0] & 0x80) return Number(b.readBigUInt64BE(b.length - 8)); // base-256 size
    return parseInt(str(b).trim() || "0", 8);
  };

  for await (const chunk of stream as AsyncIterable<Buffer>) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (skip) {
        const n = Math.min(skip, buf.length);
        buf = buf.subarray(n);
        skip -= n;
        if (skip) break;
      }
      if (collect) {
        const n = Math.min(collect.left, buf.length);
        collect.chunks.push(buf.subarray(0, n));
        buf = buf.subarray(n);
        collect.left -= n;
        if (collect.left) break;
        const body = Buffer.concat(collect.chunks).toString("utf8");
        if (collect.kind === "longname") pending.path = body.replace(/\0[\s\S]*$/, "");
        else
          for (const rec of body.split("\n")) {
            const kv = rec.replace(/^\d+ /, "");
            if (kv.startsWith("path=")) pending.path = kv.slice(5);
            if (kv.startsWith("mtime=")) pending.mtime = Number(kv.slice(6));
          }
        skip = collect.pad;
        collect = null;
        continue;
      }
      if (buf.length < 512) break;
      const h = buf.subarray(0, 512);
      buf = buf.subarray(512);
      if (h.every((x) => x === 0)) continue; // end-of-archive padding
      const size = oct(h.subarray(124, 136));
      const type = String.fromCharCode(h[156] || 48);
      const pad = (512 - (size % 512)) % 512;
      if (type === "x" || type === "L") {
        collect = { kind: type === "x" ? "pax" : "longname", left: size, pad, chunks: [] };
        continue;
      }
      if (type === "0" || type === "\0" || type === "7") {
        const prefix = str(h.subarray(345, 500));
        const name = pending.path ?? (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100)));
        const mtime = pending.mtime ?? oct(h.subarray(136, 148));
        const path = name.replace(/^\.\//, "");
        // macOS tar adds AppleDouble "._name" entries for extended attributes: not sessions.
        if (path.endsWith(".jsonl") && !path.split("/").pop()!.startsWith("._")) files.push({ path, bytes: size, mtime: new Date(mtime * 1000).toISOString() });
      }
      pending = {};
      skip = size + pad;
      if (files.length > MAX_MANIFEST_FILES) throw new Error("too many files");
    }
  }
  return files;
}

/** A readable name for where a session came from: the Claude Code project or the Codex day. */
export function groupOf(source: string, path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (source === "codex") {
    const i = parts.findIndex((p, k) => /^\d{4}$/.test(p) && /^\d{2}$/.test(parts[k + 1] ?? "") && /^\d{2}$/.test(parts[k + 2] ?? ""));
    return i >= 0 ? `${parts[i]}-${parts[i + 1]}-${parts[i + 2]}` : "Codex sessions";
  }
  // Claude Code keeps one folder per project, named after its path with / turned into -.
  const project = parts.find((p) => p.startsWith("-")) ?? (parts.length > 1 ? parts[parts.length - 2] : "Sessions");
  return project.replace(/^-(Users|home)-[^-]+-/, "~/").replace(/^-/, "/");
}
