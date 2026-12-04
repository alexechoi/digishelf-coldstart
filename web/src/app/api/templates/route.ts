import { marketUrl } from "@/lib/market";
import { createClient } from "@/lib/supabase/server";

const privateHeaders = { "Cache-Control": "private, no-store" };
const fail = (message: string, status: number) => Response.json({ detail: message }, { status, headers: privateHeaders });

async function forward(request: Request) {
  const write = request.method !== "GET";
  if (write && request.headers.get("x-digishelf-library") !== "1") return fail("Use the library form.", 403);
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const order = params.get("order");
  const publish = params.has("publish");
  if (order !== null && (request.method !== "GET" || !/^ord_[a-f0-9]{12}$/.test(order))) return fail("Order not found.", 404);
  if (publish && (request.method !== "POST" || !id)) return fail("Select a skill to publish.", 400);
  if (id !== null && !/^tpl_[a-f0-9]{12}$/.test(id)) return fail("Package not found.", 404);
  if (request.method === "DELETE" && !id) return fail("Select a package.", 400);
  if (request.method === "POST" && Number(request.headers.get("content-length")) > 5 * 1024 * 1024) {
    return fail("Uploads can be up to 5 MiB.", 413);
  }
  try {
    const client = await createClient();
    const { data: { session } } = await client.auth.getSession();
    if (!session) return fail("Sign in to open your library.", 401);
    // The market API verifies the bearer token with Supabase for every operation.
    let path = "/account/templates";
    const init: RequestInit & { duplex?: "half" } = {
      method: request.method, cache: "no-store", signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/octet-stream" },
    };
    if (order) {
      path = "/account/purchases/" + order + "/package";
    } else if (publish) {
      path += "/" + id + "/publish";
      init.headers = { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" };
      init.body = request.body;
      init.duplex = "half";
    } else if (request.method === "POST") {
      const fields = new URLSearchParams();
      for (const key of ["filename", "title", "kind"]) fields.set(key, params.get(key) || "");
      path += "?" + fields;
      init.body = request.body;
      init.duplex = "half";
    } else if (id) {
      path += "/" + id + (request.method === "GET" ? "/download" : "");
    }
    const result = await fetch(marketUrl() + path, init);
    const headers = new Headers(privateHeaders);
    for (const key of ["content-type", "content-disposition", "x-content-type-options"]) {
      const value = result.headers.get(key);
      if (value) headers.set(key, value);
    }
    return new Response(result.body, { status: result.status, headers });
  } catch {
    return fail("The library is temporarily unavailable.", 503);
  }
}

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
