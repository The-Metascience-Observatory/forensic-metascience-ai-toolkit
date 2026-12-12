import { identity } from "@/lib/auth";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { NO_PUBLISHER, publisherDir, publisherJson } from "@/lib/publisher";
import { guard } from "@/lib/routeGuard";
import { paperAbsDir } from "@/lib/store";

export const dynamic = "force-dynamic";

const WHO = new Set(["journal", "authors", "pubpeer"]);

const noPublisher = () => Response.json({ error: NO_PUBLISHER }, { status: 404 });

function reply(out: unknown) {
  const o = (out || {}) as { refused?: string };
  return o.refused ? Response.json({ error: o.refused }, { status: 400 })
    : Response.json(out, { headers: { "cache-control": "no-store" } });
}

/** The paper's "journal emailed" / "authors emailed" / "PubPeer posted"
 *  events, from drafts marked sent or posted and from the "Mark email sent"
 *  and "Mark PubPeer done" buttons. These live in the optional findings
 *  publisher (lib/publisher.ts); without one the route answers 404. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const project = url.searchParams.get("project") || "";
  const dir = url.searchParams.get("dir") || "";
  const refused = await guard(req, { project }); if (refused) return refused;
  if (!project || !dir) return Response.json({ error: "project and dir required" }, { status: 400 });
  if (!publisherDir()) return noPublisher();
  try {
    return reply(await publisherJson("email_sent", [await paperAbsDir(project, dir), "--list"], { timeoutMs: 30_000 }));
  } catch (e) { return jsonError(e); }
}

/** Record that the journal and/or the authors were emailed, or that a
 *  PubPeer comment was posted (`mark`, with an
 *  optional `date`), or undo such a mark (`undo`: its event id). Nothing is
 *  sent; the publisher refreshes its site snapshot but pushes nothing. */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const refused = await guard(req); if (refused) return refused;
  const body = await req.json().catch(() => ({})) as {
    project?: string; dir?: string; mark?: string[]; date?: string; undo?: string; reviewer?: string;
    /** The PubPeer comment's address (a PubPeer mark only); the publisher checks it. */
    url?: string;
  };
  const scoped = await guard(req, { project: body.project }); if (scoped) return scoped;
  if (!body.project || !body.dir) return Response.json({ error: "project and dir required" }, { status: 400 });
  if (!publisherDir()) return noPublisher();
  const marks = Array.isArray(body.mark) ? body.mark.filter((w) => WHO.has(w)) : [];
  const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : "";
  const link = typeof body.url === "string" ? body.url.trim().slice(0, 500) : "";
  if (link && !marks.includes("pubpeer")) return Response.json({ error: "a link goes with a PubPeer mark only" }, { status: 400 });
  const undo = typeof body.undo === "string" && /^[\w.:/()-]{1,300}$/.test(body.undo) ? body.undo : "";
  if (!marks.length && !undo) return Response.json({ error: "say what was done (journal, authors, pubpeer), or which mark to undo" }, { status: 400 });
  try {
    const paperAbs = await paperAbsDir(body.project, body.dir);
    const who = (identity(req)?.name || String(body.reviewer || "")).replace(/[\r\n]+/g, " ").slice(0, 80);
    const args = undo ? [paperAbs, "--undo", undo]
      : [paperAbs, "--mark", marks.join(","), "--who", who, ...(date ? ["--date", date] : []),
         ...(link ? ["--url", link] : [])];
    return reply(await publisherJson("email_sent", args, { timeoutMs: 120_000 }));
  } catch (e) { return jsonError(e); }
}
