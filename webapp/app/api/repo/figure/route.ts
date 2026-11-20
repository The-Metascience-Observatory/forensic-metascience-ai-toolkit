import fsp from "node:fs/promises";

import { jsonError } from "@/lib/err";
import { figureSaveName } from "@/lib/figureName";
import { paperRepo } from "@/lib/repoInfo";
import { figureFile } from "@/lib/reproRepo";
import { guard } from "@/lib/routeGuard";

export const dynamic = "force-dynamic";

/** One overlay figure of the paper's reproduction repository
 *  (`<repo>/overlays/<name>.png`), or of the paper's own folder
 *  (`<paper>/overlays/<name>.png`) when it has no repository: a published
 *  figure with the points a generator reproduces marked on it. Read access
 *  is the project's own. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const project = url.searchParams.get("project") || "";
  const dir = url.searchParams.get("dir") || "";
  const name = url.searchParams.get("name") || "";
  const refused = await guard(req, { project }); if (refused) return refused;
  if (!project || !dir || !name) return Response.json({ error: "project, dir and name required" }, { status: 400 });
  try {
    const { paperAbs, repoAbs } = await paperRepo(project, dir);
    const file = await figureFile(repoAbs ?? paperAbs, name).catch((e) => e as Error);
    if (file instanceof Error) return Response.json({ error: file.message }, { status: 404 });
    const etag = `"${file.size.toString(16)}-${Math.round(file.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": "image/png", "X-Content-Type-Options": "nosniff",
      // Saved under the paper's folder name too; `download=1` saves at once.
      "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${figureSaveName(dir, name)}"`,
      // Redrawn figures keep their name, so the browser asks again each time.
      "Cache-Control": "private, no-cache", ETag: etag,
    };
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(new Uint8Array(await fsp.readFile(file.abs)), { headers });
  } catch (e) { return jsonError(e); }
}
