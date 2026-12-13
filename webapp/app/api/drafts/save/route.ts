import { identity } from "@/lib/auth";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { recordSent, saveDraft, type DraftEdit } from "@/lib/paperDrafts";
import { publisherDir, publisherJson } from "@/lib/publisher";
import { guard } from "@/lib/routeGuard";
import { paperAbsDir } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Save a reviewer's edits to one draft (recipients, subject, body), or mark
 *  it sent / posted. Nothing is sent from here. */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const refused = await guard(req); if (refused) return refused;
  const body = await req.json().catch(() => ({})) as DraftEdit & {
    project?: string; dir?: string; name?: string; reviewer?: string;
  };
  const scoped = await guard(req, { project: body.project }); if (scoped) return scoped;
  if (!body.project || !body.dir || !body.name) {
    return Response.json({ error: "project, dir and name required" }, { status: 400 });
  }
  try {
    const paperAbs = await paperAbsDir(body.project, body.dir);
    const who = identity(req)?.name || String(body.reviewer || "");
    const { to, cc, subject, body: text, markdown, sent } = body;
    let draft = await saveDraft(paperAbs, body.name, { to, cc, subject, body: text, markdown, sent }, who);
    // With a findings publisher (lib/publisher.ts), an email marked sent or a
    // PubPeer comment marked posted (or either unmarked) is also recorded
    // there; the draft says how that went. Nothing is pushed anywhere.
    if (typeof sent === "boolean" && publisherDir()) {
      draft = await recordSent(paperAbs, draft, sent, who,
        (args) => publisherJson("draft_sent", args, { timeoutMs: 120_000 }));
    }
    return Response.json(draft);
  } catch (e) { return jsonError(e); }
}
