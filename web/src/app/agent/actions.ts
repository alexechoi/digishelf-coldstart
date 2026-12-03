"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanFiles, filesFromArchive, readManifest, writeManifest } from "@/lib/session-manifest";
import { createClient } from "@/lib/supabase/server";

export type ProfileState = {
  error?: string;
  saved?: boolean;
  values?: { handle: string; display_name: string; bio: string; sells: string; buys: string };
};

const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "").trim();

/** Creates or updates the signed-in user's DigiSelf profile (RLS + column grants limit this to profile fields). */
export async function saveProfile(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const values = {
    handle: text(formData, "handle").toLowerCase(),
    display_name: text(formData, "display_name"),
    bio: text(formData, "bio"),
    sells: text(formData, "sells"),
    buys: text(formData, "buys"),
  };
  if (!HANDLE_RE.test(values.handle)) {
    return { values, error: "Handle: 3-32 characters, lowercase letters, numbers and dashes, not starting or ending with a dash." };
  }
  if (!values.display_name || values.display_name.length > 80) return { values, error: "Name: 1-80 characters." };
  if (values.bio.length > 500) return { values, error: "Bio: at most 500 characters." };
  if (values.sells.length > 2000 || values.buys.length > 2000) {
    return { values, error: "What you sell and buy: at most 2000 characters each." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { values, error: "Your session expired. Sign in again." };

  const { data: existing } = await supabase.from("digiselves").select("id").maybeSingle();
  const { error } = existing
    ? await supabase.from("digiselves").update(values).eq("id", existing.id)
    : await supabase.from("digiselves").insert({ user_id: user.id, ...values });

  if (error) {
    if (error.code === "23505") return { values, error: `@${values.handle} is taken. Pick another handle.` };
    if (error.message.includes("handle cannot change")) {
      return { values, error: "The handle can't change after launch: it is your agent's identity on the market." };
    }
    return { values, error: "Could not save. Try again." };
  }
  revalidatePath("/agent");
  return { values, saved: true };
}

export type LaunchState = { error?: string };

/** Queues the DigiSelf for the backend worker (public.launch_digiself checks ownership, state and uploads). */
export async function launchDigiSelf(): Promise<LaunchState> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_digiself");
  if (error) {
    if (error.message.includes("upload your sessions")) return { error: "Upload at least one batch of sessions first." };
    if (error.message.includes("nothing to launch")) return { error: "Create your DigiSelf first, or it is already launching." };
    return { error: "Could not launch. Try again." };
  }
  revalidatePath("/agent");
  return {};
}

// Browser uploads: one gzipped object per session file under sessions/<user_id>/<upload_id>/.

const MAX_FILES = 500;
const MAX_FILE_BYTES = 200 * 1024 * 1024; // raw; the bucket caps each gzipped object at 50 MB
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

export type UploadTarget = { name: string; url: string };
export type StartUpload = { uploadId?: string; targets?: UploadTarget[]; error?: string };

function objectName(index: number, path: string) {
  // Keep the project folder in the name: it tells the persona builder which repo a session came from.
  const safe = path.replace(/^\/+/, "").replace(/\//g, "__").replace(/[^A-Za-z0-9._-]/g, "_").slice(-180);
  return `${String(index).padStart(4, "0")}-${safe}.gz`;
}

export async function startBrowserUpload(
  files: { path: string; size: number; mtime?: number }[],
  source: "claude-code" | "codex" = "claude-code",
): Promise<StartUpload> {
  if (source !== "claude-code" && source !== "codex") return { error: "Unknown session source." };
  if (!Array.isArray(files) || files.length === 0) return { error: "Choose at least one .jsonl file." };
  if (files.length > MAX_FILES) return { error: `Choose at most ${MAX_FILES} files at a time.` };
  if (files.some((f) => !Number.isFinite(f.size) || f.size < 1 || f.size > MAX_FILE_BYTES)) {
    return { error: "Each file must be between 1 byte and 200 MB." };
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_TOTAL_BYTES) return { error: "That's over 500 MB. Pick fewer or newer sessions." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Your session expired. Sign in again." };

  const admin = createAdminClient();
  const uploadId = crypto.randomUUID();
  const prefix = `${user.id}/${uploadId}/`;
  const { error: insertError } = await admin.from("session_uploads").insert({
    id: uploadId,
    user_id: user.id,
    source,
    format: "files",
    storage_path: prefix,
    file_count: files.length,
    bytes: total,
  });
  if (insertError) return { error: "Could not start the upload. Try again." };
  const manifestFiles = cleanFiles(files.map((f) => ({ path: f.path, bytes: f.size, mtime: f.mtime })));
  if (manifestFiles) await writeManifest(admin, user.id, uploadId, source, manifestFiles).catch(() => undefined);

  const targets: UploadTarget[] = [];
  for (let i = 0; i < files.length; i += 20) {
    const batch = files.slice(i, i + 20).map(async (f, j) => {
      const name = objectName(i + j, f.path);
      const { data, error } = await admin.storage.from("sessions").createSignedUploadUrl(prefix + name);
      if (error || !data) throw new Error("signed url");
      return { name, url: data.signedUrl };
    });
    try {
      targets.push(...(await Promise.all(batch)));
    } catch {
      await admin.from("session_uploads").update({ status: "failed" }).eq("id", uploadId);
      return { error: "Could not prepare the upload. Try again." };
    }
  }
  return { uploadId, targets };
}

/** Confirms every object landed, then marks the upload done (or failed). */
export async function completeBrowserUpload(uploadId: string): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Your session expired. Sign in again." };

  const admin = createAdminClient();
  const { data: upload } = await admin
    .from("session_uploads")
    .select("id, storage_path, file_count, format")
    .eq("id", uploadId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!upload || upload.format !== "files") return { error: "No such upload." };

  const { data: objects } = await admin.storage
    .from("sessions")
    .list(upload.storage_path.replace(/\/$/, ""), { limit: 1000 });
  const stored = objects?.length ?? 0;
  const complete = stored >= upload.file_count;
  const { error: updateError } = await admin
    .from("session_uploads")
    .update({ status: complete ? "uploaded" : "failed", completed_at: new Date().toISOString() })
    .eq("id", upload.id);
  if (updateError) return { error: "Could not confirm the upload. Try again." };
  revalidatePath("/agent");
  revalidatePath("/account");
  return complete ? {} : { error: `Only ${stored} of ${upload.file_count} files arrived. Try again.` };
}

/** Builds the file list of an older CLI upload from its archive, once, so /agent can show it. */
export async function indexUpload(uploadId: string): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Your session expired. Sign in again." };

  const admin = createAdminClient();
  const { data: upload } = await admin
    .from("session_uploads")
    .select("id, storage_path, source, format, status")
    .eq("id", uploadId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!upload || upload.status !== "uploaded") return { error: "No such upload." };
  if (await readManifest(admin, user.id, upload.id)) return {};

  try {
    let files;
    if (upload.format === "files") {
      const { data: objects } = await admin.storage.from("sessions").list(upload.storage_path.replace(/\/$/, ""), { limit: 1000 });
      files = (objects ?? []).map((o) => ({
        path: o.name.replace(/^\d{4}-/, "").replace(/\.gz$/, "").replace(/__/g, "/"),
        bytes: Number(o.metadata?.size ?? 0),
        mtime: o.created_at ?? undefined,
      }));
    } else {
      files = await filesFromArchive(admin, upload.storage_path);
    }
    await writeManifest(admin, user.id, upload.id, upload.source, files);
  } catch {
    return { error: "Couldn't read that upload." };
  }
  revalidatePath("/agent");
  return {};
}
