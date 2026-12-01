import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";

import { errMsg } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { guard } from "@/lib/routeGuard";
import { pyJson, pyModuleJson } from "@/lib/python";
import { websiteDir } from "@/lib/websiteDir";
import { NO_PUBLISHER, publisherDir, publisherJson } from "@/lib/publisher";
import { identity } from "@/lib/auth";
import { workbench } from "@/lib/workbench";
import { OVERRIDE_LOG, overrideConfirmed, overrideLine } from "@/lib/embargoOverride";
import { citationFrom, normalisePubpeerUrl, pngSize, type WebsiteCitation } from "@/lib/websiteFinding";

export const dynamic = "force-dynamic";

const MAX_PNG_BYTES = 25 * 1024 * 1024;
const EMBARGO_MARKER = "EMBARGO.json";

/** The first EMBARGO.json at or above the paper folder. A corpus under a
 * selection embargo carries one at its root, and nothing from it may be
 * published (history_publication.assert_not_embargoed). */
function embargoMarker(dir: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const marker = path.join(d, EMBARGO_MARKER);
    if (fs.existsSync(marker)) return marker;
    if (path.dirname(d) === d) return null;
  }
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The papers already shown in the website's image scan project: DOI
 *  (lowercased), the id of the paper's page and the PubPeer link entered with
 *  it. The image finding page badges a paper from this. A publisher that
 *  cannot answer is an empty list plus the reason, never an error page;
 *  without a findings publisher (lib/publisher.ts) the list is empty and
 *  `enabled` is false. */
export async function GET(req: Request) {
  const refused = await guard(req); if (refused) return refused;
  if (!publisherDir()) return NextResponse.json({ exported: [], enabled: false });
  try {
    const out = await publisherJson("image_finding", ["list"], { timeoutMs: 30_000 }) as { exported?: unknown; error?: string };
    const rows = Array.isArray(out?.exported) ? out.exported as Record<string, unknown>[] : [];
    const exported = rows.filter(f => f && f.doi).map(f => ({ doi: String(f.doi).toLowerCase(), id: String(f.id || ""),
      pubpeerUrl: normalisePubpeerUrl(String(f.pubpeerUrl || "")) }));
    return NextResponse.json({ exported, ...(out?.error ? { error: out.error } : {}) });
  } catch (e) {
    return NextResponse.json({ exported: [], error: `Could not read the website's findings: ${errMsg(e)}` });
  }
}

/** Add a PubPeer-reported image finding to the website's findings pages,
 *  through the findings publisher (`findings_publisher.image_finding`): the
 *  figure PNG goes to the publisher's image store, the paper is recorded as
 *  shown with its PubPeer link, and the site snapshot in the local website
 *  checkout is rewritten. Committing and deploying stay with the person, so
 *  nothing here reaches the public site.
 *  A paper already shown is refused (409, code "exists", its page id) unless
 *  `replace` names that id: its link, comment, date, citation and image are
 *  then overwritten. */
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const refused = await guard(req); if (refused) return refused;
  let form: FormData;
  try { form = await req.formData(); } catch { return fail("expected multipart form data"); }
  const field = (k: string) => { const v = form.get(k); return typeof v === "string" ? v.trim() : ""; };
  const project = field("project"), dir = field("dir");
  const summary = field("summary").replace(/\s+/g, " ");
  const alt = field("alt") || "Annotated comparison with the matching regions outlined.";
  const submitted = field("submitted");
  const pubpeerUrl = normalisePubpeerUrl(field("pubpeerUrl"));
  const image = form.get("image");
  if (!project || !dir) return fail("project and dir required");
  const scoped = await guard(req, { project }); if (scoped) return scoped;
  if (!publisherDir()) return fail(NO_PUBLISHER, 404);
  if (!pubpeerUrl) return fail("That is not a PubPeer publication link (https://pubpeer.com/publications/…).");
  if (!summary) return fail("The comment text is empty.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(submitted)) return fail("The submission date must be YYYY-MM-DD.");
  if (!(image instanceof Blob) || image.size > MAX_PNG_BYTES) return fail("A summary-figure PNG (at most 25 MB) is required.");
  const bytes = new Uint8Array(await image.arrayBuffer());
  const size = pngSize(bytes);
  if (!size) return fail("The image is not a PNG.");

  let paperDir: string;
  try {
    const target = await workbench("reveal_target", { project, dir, component: "image_forensics" });
    paperDir = String(target.directory);
  } catch (e) { return fail(`Could not find the paper folder: ${errMsg(e)}`, 404); }
  const marker = embargoMarker(paperDir);
  // Lifted only by a typed confirmation, checked HERE; one finding per request.
  if (marker && !overrideConfirmed(field("embargoOverride"))) {
    return NextResponse.json({ error: `Refused: ${marker} marks this corpus as under a selection embargo, so nothing from it may be published.`,
      code: "embargo", marker }, { status: 403 });
  }

  let doi: string, citation: WebsiteCitation | null;
  try {
    const local = await pyJson(["fetch-metadata", "--offline", paperDir], { timeoutMs: 60_000 }) as Record<string, unknown>;
    doi = String(local?.doi || "").trim();
    if (!doi) return fail("This paper has no DOI on record, so it cannot be cited on the website.", 422);
    const meta = await pyModuleJson("forensic_metascience_ai_toolkit.fetch_metadata_from_doi", [doi], { timeoutMs: 90_000 }) as Record<string, unknown>;
    citation = citationFrom(meta, doi);
  } catch (e) { return fail(`Citation lookup failed: ${errMsg(e)}`, 502); }
  if (!citation) return fail(`The DOI APIs returned no title or authors for ${doi}.`, 502);

  // The override is recorded before anything is published: if the record
  // cannot be kept, nothing is published.
  if (marker) {
    try {
      fs.appendFileSync(path.join(path.dirname(marker), OVERRIDE_LOG),
        overrideLine({ project, dir, doi, website_id: doi, marker }));
    } catch (e) { return fail(`Could not record the embargo override, so nothing was published: ${errMsg(e)}`, 500); }
  }
  const who = (identity(req)?.name || field("reviewer")).replace(/[\r\n]+/g, " ").slice(0, 80);
  const replace = field("replace");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "add-to-website-"));
  let out: { id?: string; doi?: string; page?: string; image?: string; replaced?: boolean; exists?: string;
    refused?: string; error?: string; snapshot_error?: string };
  try {
    const entryPath = path.join(tmp, "entry.json"), pngPath = path.join(tmp, "summary.png");
    fs.writeFileSync(pngPath, bytes);
    fs.writeFileSync(entryPath, JSON.stringify({ doi, citation, pubpeerUrl, submitted, summary,
      image: { width: size.width, height: size.height, alt } }));
    out = await publisherJson("image_finding", ["add", entryPath, pngPath, "--who", who,
      ...(replace ? ["--replace", replace] : [])], { timeoutMs: 180_000 }) as typeof out;
  } catch (e) { return fail(`Adding to the website failed: ${errMsg(e)}`, 500); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (out?.exists) {
    return NextResponse.json({ error: `This paper is already on the website as "${out.exists}".`,
      code: "exists", id: String(out.exists) }, { status: 409 });
  }
  if (out?.refused) return fail(out.refused);
  if (!out?.id) return fail(out?.error || "The findings publisher gave no answer.", 500);
  return NextResponse.json({
    id: out.id, doi, website: websiteDir(), page: out.page, image: out.image,
    ...(out.replaced ? { replaced: true } : {}), ...(marker ? { embargoOverridden: marker } : {}),
    ...(out.snapshot_error ? { snapshotError: out.snapshot_error } : {}),
  });
}
