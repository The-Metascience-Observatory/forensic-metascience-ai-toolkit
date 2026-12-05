import { guard } from "@/lib/routeGuard";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { workbench } from "@/lib/workbench";
export const dynamic = "force-dynamic";

/** The spreadsheet as an .xlsx with the whole-sheet view's highlighting on
 *  every sheet (copy_issues.highlighted_xlsx). POST: the highlights are too
 *  long for a query string. Reads only. */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const refused = await guard(req, { project: String(body.project || "") }); if (refused) return refused;
  try {
    const out = await workbench("sheet", {
      project: body.project, slug: body.slug, dir: body.dir, f: body.f, download: true,
      name: typeof body.name === "string" ? body.name : undefined,
      highlights: Array.isArray(body.highlights) ? body.highlights : [],
      layers: Array.isArray(body.layers) ? body.layers : [],
      selected: typeof body.selected === "number" ? body.selected : null,
    }) as { filename: string; data: string };
    const name = out.filename || "highlighted.xlsx";
    return new Response(Buffer.from(out.data, "base64"), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
