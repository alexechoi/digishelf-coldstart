import { readFile } from "node:fs/promises";
import path from "node:path";
import { publicOrigin } from "@/lib/origin";

const SCRIPT_PATH = path.join(process.cwd(), "src/lib/scripts/upload.sh");

/** Serves the one-line upload script with this site's origin filled in. */
export async function GET(request: Request) {
  const script = await readFile(SCRIPT_PATH, "utf8");
  return new Response(script.replaceAll("__ORIGIN__", publicOrigin(request.headers, request.url)), {
    headers: {
      "Content-Type": "text/x-shellscript; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
