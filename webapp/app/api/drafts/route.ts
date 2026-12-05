import path from "node:path";

import { identity } from "@/lib/auth";
import { footerParts } from "@/lib/emailFooter";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import {
  KINDS, detachedPython, imageFinding, isKind, listDrafts, paperXmlAddresses, readJob, startJob,
} from "@/lib/paperDrafts";
import { pyModuleJson, pythonBin, pythonEnv, repoRoot } from "@/lib/python";
import { currentUser, readProfile } from "@/lib/profiles";
import { paperRepo, repoInfo } from "@/lib/repoInfo";
import { guard } from "@/lib/routeGuard";
import { loadSettings } from "@/lib/settings";
import { paperAbsDir, projectFolders } from "@/lib/store";

export const dynamic = "force-dynamic";

async function state(paperAbs: string) {
  const [email, pubpeer] = await Promise.all(KINDS.map((k) => readJob(paperAbs, k)));
  return { jobs: { email, pubpeer }, drafts: await listDrafts(paperAbs) };
}

/** The paper's drafts and the progress of any job making one. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const project = url.searchParams.get("project") || "";
  const dir = url.searchParams.get("dir") || "";
  const refused = await guard(req, { project }); if (refused) return refused;
  if (!project || !dir) return Response.json({ error: "project and dir required" }, { status: 400 });
  try {
    return Response.json(await state(await paperAbsDir(project, dir)), { headers: { "cache-control": "no-store" } });
  } catch (e) { return jsonError(e); }
}

/** Start drafting an email (to the journal, authors in copy) or a PubPeer
 *  comment. Returns at once; the page polls GET. Nothing is ever sent.
 *  With `blank`, a PubPeer comment is not drafted: an empty one is written at
 *  once for the reviewer to fill in by hand (no model is called). */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const refused = await guard(req); if (refused) return refused;
  const body = await req.json().catch(() => ({})) as {
    project?: string; dir?: string; kind?: string; exclude?: unknown; reviewer?: string; image?: unknown;
    blank?: boolean; addressesOnly?: boolean;
  };
  const scoped = await guard(req, { project: body.project }); if (scoped) return scoped;
  if (!body.project || !body.dir || !isKind(body.kind)) {
    return Response.json({ error: "project, dir and kind (email or pubpeer) required" }, { status: 400 });
  }
  if (body.blank) {
    if (body.kind !== "pubpeer") return Response.json({ error: "only a PubPeer comment can be written without drafting" }, { status: 400 });
    try {
      const paperAbs = await paperAbsDir(body.project, body.dir);
      const who = currentUser(identity(req), String(body.reviewer || ""), loadSettings().reviewers);
      const authors = await paperXmlAddresses(paperAbs).catch(() => [] as string[]);
      const out = await pyModuleJson("forensic_metascience_ai_toolkit.drafts", [
        paperAbs, "--kind", "pubpeer", "--blank", "--who", who.name.replace(/[\r\n]+/g, " ").slice(0, 80),
        "--authors", authors.join(","),
      ], { timeoutMs: 60_000 }) as { ok?: boolean; error?: string };
      if (!out?.ok) return Response.json({ error: out?.error || "the blank draft was not written" }, { status: 400 });
      return Response.json(await state(paperAbs));
    } catch (e) { return jsonError(e); }
  }
  try {
    const { paperAbs, repoAbs } = await paperRepo(body.project, body.dir);
    const [authors, info] = await Promise.all([
      paperXmlAddresses(paperAbs).catch(() => [] as string[]),
      repoInfo(paperAbs, repoAbs).catch(() => null),
    ]);
    // The journal-contact cache is shared by the project's papers.
    const roots = await projectFolders(body.project).catch(() => [] as string[]);
    const contactsDir = roots.find((r) => !path.relative(r, paperAbs).startsWith("..")) ?? path.dirname(paperAbs);
    // The sender: their name signs the email, their footer goes under it,
    // their Settings choose the model.
    const who = currentUser(identity(req), String(body.reviewer || ""), loadSettings().reviewers);
    const profile = readProfile(who.key);
    await startJob(paperAbs, {
      kind: body.kind,
      authors,
      who: who.name,
      footer: footerParts(profile.email_footer),
      repoUrl: info?.repo?.url || "",
      repoVisibility: info?.repo?.visibility || "",
      contactsDir,
      exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : [],
      // The model the user picked in Settings (Sonnet until they pick).
      model: profile.draft_model,
      // API, CLI or API-then-CLI, as picked in Settings.
      backend: profile.draft_backend,
      // From the image review page: the duplication on screen.
      image: imageFinding(body.image),
      // "Get emails": the addresses and the citation line, no drafting.
      addressesOnly: body.addressesOnly === true && body.kind === "email",
    }, detachedPython(pythonBin(), repoRoot(), pythonEnv()));
    return Response.json(await state(paperAbs));
  } catch (e) { return jsonError(e, /already being drafted/.test(String(e)) ? 409 : 400); }
}
