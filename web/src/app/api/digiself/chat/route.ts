import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicOrigin } from "@/lib/origin";
import { ownerKey } from "@/lib/owner-key";
import { browserAccess } from "@/lib/market";
import { ChatError, readChatInput, startChat, openChatBrowser, readChatJob, readChatHistory, clearChatHistory, projectChatUpdate, type ChatOwner } from "@/lib/digiself-chat";

const headers = { "Cache-Control": "private, no-store" };
const signIn = "/login?next=%2Fwillowbay%2Findex.html%23village";
function json(value: unknown, status = 200) { return NextResponse.json(value, { status, headers }); }
async function context(identityOnly = false) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new ChatError("Sign in to chat with your DigiSelf.", 401);
  if (identityOnly) return { user, agent: null, owner: null };
  const { data: agent, error } = await supabase.from("digiselves").select("handle,display_name,status,status_detail,boat_sandbox_id").eq("user_id", user.id).maybeSingle();
  if (error) throw new ChatError("Could not load your DigiSelf. Try again.", 503);
  const owner: ChatOwner | null = agent?.status === "live" && typeof agent.boat_sandbox_id === "string" && /^bx_[a-z0-9]+$/i.test(agent.boat_sandbox_id)
    ? { userId: user.id, sandboxId: agent.boat_sandbox_id, handle: agent.handle } : null;
  return { user, agent, owner, supabase };
}
async function verifyBrowserAccess(viewer: Awaited<ReturnType<typeof context>>) {
  const cutoff = process.env.CREEM_LIVE_FROM;
  if (!cutoff || Date.parse(viewer.user.created_at) < Date.parse(cutoff)) return true;
  if (!viewer.supabase) throw new ChatError("Browser access could not be verified.", 503);
  const { data: { session } } = await viewer.supabase.auth.getSession();
  if (!session) throw new ChatError("Sign in to verify your browser access.", 401);
  const access = await browserAccess(session.access_token).catch(() => null);
  if (!access) throw new ChatError("Browser access could not be verified. Try again.", 503);
  return access.status === "paid" || access.status === "legacy";
}
async function requireBrowserAccess(viewer: Awaited<ReturnType<typeof context>>) {
  if (!(await verifyBrowserAccess(viewer))) throw new ChatError("Open Browser access on Your DigiSelf to unlock the browser.", 402);
}
function fail(error: unknown) {
  if (error instanceof ChatError) return json({ error: error.message, ...(error.status === 401 ? { sign_in_url: signIn } : {}) }, error.status);
  return json({ error: "Chat is temporarily unavailable. Try again in a moment." }, 503);
}

/** Readiness and private history are always the verified user's own row/VM, under RLS. */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const identityOnly = params.get("identity") === "1";
    const viewer = await context(identityOnly);
    const { user, agent, owner } = viewer;
    if (identityOnly) return json({ owner_key: ownerKey(user.id) });
    const task = params.get("task");
    if (task) {
      if (!owner) throw new ChatError("Your DigiSelf is not live yet. Finish launching it first.", 409);
      if (new URL(request.url).searchParams.get("stream") === "1") {
        const encoder = new TextEncoder();
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const started = Date.now();
        const stream = new ReadableStream({
          start(controller) {
            let previous = "";
            const close = () => { if (!cancelled) { cancelled = true; clearTimeout(timer); controller.close(); } };
            const push = (value: unknown) => {
              if (cancelled) return;
              const data = JSON.stringify(value);
              if (data !== previous) { controller.enqueue(encoder.encode(`event: update\ndata: ${data}\n\n`)); previous = data; }
            };
            const poll = async () => {
              if (cancelled) return;
              try {
                const result = projectChatUpdate(await readChatJob(owner, task));
                push(result);
                if (result.status === "completed" || result.status === "failed") { close(); return; }
              } catch (error) {
                if (error instanceof ChatError && error.status < 500) { push({ status: "failed", error: error.message }); close(); return; }
                push({ status: "reconnecting" });
              }
              if (Date.now() - started > 12 * 60 * 1000) { close(); return; }
              if (!cancelled) timer = setTimeout(poll, 1200);
            };
            request.signal.addEventListener("abort", close, { once: true });
            controller.enqueue(encoder.encode(": connected\n\n"));
            void poll();
          },
          cancel() { cancelled = true; clearTimeout(timer); },
        });
        return new Response(stream, { headers: { ...headers, "Content-Type": "text/event-stream", "Connection": "keep-alive", "X-Accel-Buffering": "no", "Cache-Control": "private, no-store, no-transform" } });
      }
      return json(projectChatUpdate(await readChatJob(owner, task)));
    }
    let turns = [];
    let warning: string | null = null;
    if (owner && process.env.BOAT_AGENTS_API_KEY) {
      try { turns = await readChatHistory(owner); } catch { warning = "Your Boat VM is not reachable right now. You can try sending again later."; }
    }
    const browserLocked = owner && !(await verifyBrowserAccess(viewer).catch(() => false));
    return json({ ...(browserLocked ? { browser_locked: true } : {}), user_key: user.id, owner_key: ownerKey(user.id), agent: agent ? { handle: agent.handle, name: agent.display_name, status: agent.status, detail: agent.status_detail } : null,
      ready: Boolean(owner && process.env.BOAT_AGENTS_API_KEY), turns, warning, setup_url: "/agent" });
  } catch (error) { return fail(error); }
}

/** Starts one bounded background turn; long work is polled so HTTP timeouts do not fake a result. */
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== publicOrigin(request.headers, request.url)) throw new ChatError("Use the chat on this site.", 403);
    if (new URL(request.url).searchParams.get("desktop") === "1") {
      const viewer = await context();
      const { owner } = viewer;
      if (!owner) throw new ChatError("Your DigiSelf is not live yet. Finish launching it first.", 409);
      await requireBrowserAccess(viewer);
      const desktop = await openChatBrowser(owner);
      return new Response(null, { status: 303, headers: { ...headers, Location: desktop.href, "Referrer-Policy": "no-referrer" } });
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new ChatError("Send JSON.", 415);
    if (Number(request.headers.get("content-length")) > 16000) throw new ChatError("Message is too large.", 413);
    const viewer = await context();
    const { owner } = viewer;
    if (!owner) throw new ChatError("Your DigiSelf is not live yet. Finish launching it on Your DigiSelf first.", 409);
    const reader = request.body?.getReader();
    if (!reader) throw new ChatError("Send valid JSON.", 400);
    const decoder = new TextDecoder();
    let raw = "", bytes = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 16000) { await reader.cancel(); throw new ChatError("Message is too large.", 413); }
      raw += decoder.decode(chunk.value, { stream: true });
    }
    raw += decoder.decode();
    let value;
    try { value = JSON.parse(raw); } catch { throw new ChatError("Send valid JSON.", 400); }
    const input = readChatInput(value);
    if (input.browser) await requireBrowserAccess(viewer);
    return json(await startChat(owner, input), 202);
  } catch (error) { return fail(error); }
}

/** Clears only the verified owner's saved web-chat conversation. */
export async function DELETE(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== publicOrigin(request.headers, request.url)) throw new ChatError("Use the chat on this site.", 403);
    const { owner } = await context();
    if (!owner) throw new ChatError("Your DigiSelf is not live yet. Finish launching it first.", 409);
    return json(await clearChatHistory(owner));
  } catch (error) { return fail(error); }
}
