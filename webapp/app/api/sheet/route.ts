import { guard } from "@/lib/routeGuard";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { NextResponse } from "next/server";
import { workbench } from "@/lib/workbench";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const p = Object.fromEntries(new URL(req.url).searchParams);
  const refused = await guard(req, { project: p.project }); if (refused) return refused;
  try {
    return NextResponse.json(
      await workbench("sheet", { ...p, highlights: JSON.parse(p.highlights || "[]") }),
    );
  } catch (e) {
    return jsonError(e);
  }
}
/** The same read with the highlights in the body: a whole sheet with every
 *  flagged group's cells is too long for a query string. Reads only. */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const refused = await guard(req, { project: String(body.project || "") }); if (refused) return refused;
  try {
    return NextResponse.json(await workbench("sheet", {
      project: body.project, slug: body.slug, dir: body.dir, f: body.f,
      sheet: body.sheet || undefined, whole: Boolean(body.whole),
      highlights: Array.isArray(body.highlights) ? body.highlights : [],
    }));
  } catch (e) {
    return jsonError(e);
  }
}
