import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicOrigin } from "@/lib/origin";
import { ownerKey } from "@/lib/owner-key";
import { ChatError, readChatInput, startChat, openChatBrowser, readChatJob, readChatSnapshot, clearChatHistory, projectChatUpdate, type ChatOwner } from "@/lib/digiself-chat";

const headers = { "Cache-Control": "private, no-store" };
const signIn = "/login?next=%2Fwillowbay%2Findex.html%23village";
function json(value: unknown, status = 200) { return NextResponse.json(value, { status, headers }); }
async function context(identityOnly = false) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new ChatError("Sign in to chat with your DigiSelf.", 401);
  if (identityOnly) return { user, agent: null, owner: null };
  const { data: agent, error } = await supabase.from("digiselves").select("handle,market_handle,display_name,status,status_detail,boat_sandbox_id").eq("user_id", user.id).maybeSingle();
  if (error) throw new ChatError("Could not load your DigiSelf. Try again.", 503);
  const owner: ChatOwner | null = agent?.status === "live" && typeof agent.boat_sandbox_id === "string" && /^bx_[a-z0-9]+$/i.test(agent.boat_sandbox_id)
    ? { userId: user.id, sandboxId: agent.boat_sandbox_id, handle: agent.handle } : null;
  return { user, agent, owner };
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
    const { user, agent, owner } = await context(identityOnly);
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
    let snapshot: Awaited<ReturnType<typeof readChatSnapshot>> = { turns: [], working: false };
    let warning: string | null = null;
    if (owner && process.env.BOAT_AGENTS_API_KEY) {
      try { snapshot = await readChatSnapshot(owner); } catch { warning = "Your Boat VM is not reachable right now. You can try sending again later."; }
    }
    return json({ user_key: user.id, owner_key: ownerKey(user.id), agent: agent ? { handle: agent.handle, market_handle: agent.market_handle ?? null, name: agent.display_name, status: agent.status, detail: agent.status_detail } : null,
      ready: Boolean(owner && process.env.BOAT_AGENTS_API_KEY), ...snapshot, warning, setup_url: "/agent" });
  } catch (error) { return fail(error); }
}

/** Starts one bounded background turn; long work is polled so HTTP timeouts do not fake a result. */
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== publicOrigin(request.headers, request.url)) throw new ChatError("Use the chat on this site.", 403);
    if (new URL(request.url).searchParams.get("desktop") === "1") {
      const { user, owner } = await context();
      if (!owner) throw new ChatError("Your DigiSelf is not live yet. Finish launching it first.", 409);
      if (request.headers.get("x-digishelf-owner") !== ownerKey(user.id)) {
        throw new ChatError("Your account changed. Refresh chat to open its browser.", 409);
      }
      const desktop = await openChatBrowser(owner);
      return NextResponse.json({ url: desktop.href }, { headers: { ...headers, "Referrer-Policy": "no-referrer" } });
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new ChatError("Send JSON.", 415);
    if (Number(request.headers.get("content-length")) > 16000) throw new ChatError("Message is too large.", 413);
    const { user, owner } = await context();
    const expectedOwner = request.headers.get("x-digishelf-owner");
    if (expectedOwner !== null && expectedOwner !== ownerKey(user.id)) {
      throw new ChatError("Your account changed. Refresh chat before sending.", 409);
    }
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
    return json(await startChat(owner, readChatInput(value)), 202);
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
