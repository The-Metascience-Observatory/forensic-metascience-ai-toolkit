import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";

import { errMsg } from "@/lib/err";
import { findingTools } from "@/lib/findingTools";
import { rejectCrossOrigin } from "@/lib/mutation";
import { guard } from "@/lib/routeGuard";
import { pyJson, pyModuleJson } from "@/lib/python";
import { websiteDir } from "@/lib/websiteDir";
import { NO_PUBLISHER, publisherDir, publisherJson } from "@/lib/publisher";
import { identity } from "@/lib/auth";
import { workbench } from "@/lib/workbench";
import { OVERRIDE_LOG, overrideConfirmed, overrideLine } from "@/lib/embargoOverride";
import { citationFrom, defaultWebsiteImageProject, isWebsiteImageProject, normalisePubpeerUrl, type WebsiteCitation } from "@/lib/websiteFinding";
import { websiteImageInfo } from "@/lib/imageSize";
import { publishedEntryResponse, publishedImageResponse } from "@/lib/publishedWebsite";
import { WEBSITE_IMAGE_PROJECTS } from "@/lib/websiteFinding";

export const dynamic = "force-dynamic";

const MAX_PNG_BYTES = 25 * 1024 * 1024;
const MAX_IMAGES = 12;
const EXTRA_ALT = "Image added by the reviewer.";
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
  const params = new URL(req.url).searchParams;
  // Editing what is on the website (Dan, 2026-12-04): the published entry of
  // one paper page, read from the site snapshot, and its images relayed from
  // the image store (the page itself may only talk to this origin).
  if (params.has("entry")) {
    const scoped = await guard(req, { project: params.get("project") || "" }); if (scoped) return scoped;
    return publishedEntryResponse(params.get("project") || "", params.get("entry") || "",
      WEBSITE_IMAGE_PROJECTS.map(p => p.slug), "image_forensics");
  }
  if (params.has("image")) return publishedImageResponse(params.get("image") || "");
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
  try { form = await req.formData(); } catch {
    // Most often a body cut off on the way: too large for a proxy (Dan, 2026-12-04).
    const mb = Number(req.headers.get("content-length") || 0) / 1e6;
    return fail(mb > 90 ? `The upload (${Math.round(mb)} MB) is too large to send: keep it under about 90 MB in all, e.g. smaller or fewer GIFs.`
      : "The form could not be read (expected multipart form data).");
  }
  const field = (k: string) => { const v = form.get(k); return typeof v === "string" ? v.trim() : ""; };
  const project = field("project"), dir = field("dir");
  const summary = field("summary").replace(/\s+/g, " ");
  const alt = field("alt") || "Annotated comparison with the matching regions outlined.";
  const submitted = field("submitted");
  const displayFrom = field("displayFrom");
  // Who wrote the finding's text: "Written by <name>." on the website card (Dan, 2026-12-07).
  const writtenBy = field("writtenBy").replace(/\s+/g, " ").slice(0, 80);
  const pubpeerUrl = normalisePubpeerUrl(field("pubpeerUrl"));
  // The images in write-up order (the summary figure among them, at `figure`), each with a
  // caption, and the write-up text placing them with `[[image N]]` lines.
  const images = form.getAll("image");
  const captions = form.getAll("caption").map(c => (typeof c === "string" ? c.replace(/\s+/g, " ").trim() : ""));
  const figure = Math.max(0, Number(field("figure")) || 0);
  const details = field("details").replace(/\r\n?/g, "\n");
  if (!project || !dir) return fail("project and dir required");
  // The website card the paper goes on; unnamed, the one this review project preselects.
  const websiteProject = field("websiteProject") || defaultWebsiteImageProject(project);
  if (!isWebsiteImageProject(websiteProject)) return fail("That is not one of the website's image projects.");
  const scoped = await guard(req, { project }); if (scoped) return scoped;
  if (!publisherDir()) return fail(NO_PUBLISHER, 404);
  if (!pubpeerUrl) return fail("That is not a PubPeer publication link (https://pubpeer.com/publications/…).");
  if (!summary) return fail("The comment text is empty.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(submitted)) return fail("The submission date must be YYYY-MM-DD.");
  if (displayFrom && !/^\d{4}-\d{2}-\d{2}$/.test(displayFrom)) return fail("The display date must be YYYY-MM-DD.");
  if (!images.length || figure >= images.length) return fail("A summary-figure PNG (at most 25 MB) is required.");
  if (images.length > MAX_IMAGES) return fail(`At most ${MAX_IMAGES} images.`);
  const pngs: { bytes: Uint8Array; ext: "png" | "gif"; width: number; height: number }[] = [];
  for (const [i, image] of images.entries()) {
    if (!(image instanceof Blob) || image.size > MAX_PNG_BYTES) return fail(`Image ${i + 1} is missing or over 25 MB.`);
    const bytes = new Uint8Array(await image.arrayBuffer());
    // PNG, or a GIF kept as a GIF so an animation still plays on the website.
    const size = websiteImageInfo(bytes);
    if (!size) return fail(`Image ${i + 1} is not a PNG or GIF.`);
    pngs.push({ bytes, ...size });
  }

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
  const tools = await findingTools(paperDir, "image_forensics");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "add-to-website-"));
  let out: { id?: string; doi?: string; page?: string; image?: string; images?: string[]; display_from?: string | null; replaced?: boolean; exists?: string;
    project?: string;
    refused?: string; error?: string; snapshot_error?: string };
  try {
    const entryPath = path.join(tmp, "entry.json");
    const pngPaths = pngs.map((p, i) => {
      const at = path.join(tmp, `image-${i + 1}.${p.ext}`); fs.writeFileSync(at, p.bytes); return at;
    });
    fs.writeFileSync(entryPath, JSON.stringify({ doi, citation, pubpeerUrl, submitted, summary, display_from: displayFrom || null,
      project: websiteProject, details_md: details || null, written_by: writtenBy || null, tools,
      images: pngs.map((p, i) => ({ width: p.width, height: p.height, alt: i === figure ? alt : EXTRA_ALT,
        ...(captions[i] ? { caption: captions[i] } : {}) })) }));
    out = await publisherJson("image_finding", ["add", entryPath, ...pngPaths, "--who", who,
      ...(replace ? ["--replace", replace] : [])], { timeoutMs: 180_000 }) as typeof out;
  } catch (e) { return fail(`Adding to the website failed: ${errMsg(e)}`, 500); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (out?.exists) {
    return NextResponse.json({ error: `This paper is already on the website as "${out.exists}".`,
      code: "exists", id: String(out.exists), ...(out.project ? { websiteProject: out.project } : {}) }, { status: 409 });
  }
  if (out?.refused) return fail(out.refused);
  if (!out?.id) return fail(out?.error || "The findings publisher gave no answer.", 500);
  return NextResponse.json({
    id: out.id, doi, website: websiteDir(), page: out.page, image: out.image, displayFrom: out.display_from ?? null,
    websiteProject: out.project || websiteProject,
    ...(out.replaced ? { replaced: true } : {}), ...(marker ? { embargoOverridden: marker } : {}),
    ...(out.snapshot_error ? { snapshotError: out.snapshot_error } : {}),
  });
}
