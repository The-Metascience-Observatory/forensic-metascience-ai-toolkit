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
import { citationFrom, normalisePubpeerUrl, type WebsiteCitation } from "@/lib/websiteFinding";
import { websiteImageInfo } from "@/lib/imageSize";
import { publishedEntryResponse, publishedImageResponse } from "@/lib/publishedWebsite";

import { COPYPASTE_CARD, websiteCards } from "@/lib/websiteCards";
import { dataComponent, findingTools } from "@/lib/findingTools";

/** The website card copy-paste findings go on (`findings_publisher.data_finding.PROJECT`).
 *  An RNG screen's papers go on its RNG cards instead (lib/websiteCards.ts). */
const DATA_PROJECT = COPYPASTE_CARD;

export const dynamic = "force-dynamic";

const MAX_PNG_BYTES = 25 * 1024 * 1024;
const MAX_IMAGES = 12;
const EMBARGO_MARKER = "EMBARGO.json";

function embargoMarker(dir: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const marker = path.join(d, EMBARGO_MARKER);
    if (fs.existsSync(marker)) return marker;
    if (path.dirname(d) === d) return null;
  }
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The papers already shown in the website's copy-paste project (the Europe PMC
 *  supplementary files scan): DOI (lowercased), page id and PubPeer link. */
export async function GET(req: Request) {
  const refused = await guard(req); if (refused) return refused;
  // Editing what is on the website (Dan, 2026-12-04): the published entry and
  // its images, read back for the form (see lib/publishedWebsite.ts).
  const params = new URL(req.url).searchParams;
  if (params.has("entry")) {
    const scoped = await guard(req, { project: params.get("project") || "" }); if (scoped) return scoped;
    const project = params.get("project") || "";
    return publishedEntryResponse(project, params.get("entry") || "", websiteCards(project));
  }
  if (params.has("image")) return publishedImageResponse(params.get("image") || "");
  if (!publisherDir()) return NextResponse.json({ exported: [], enabled: false });
  try {
    const out = await publisherJson("data_finding", ["list"], { timeoutMs: 30_000 }) as { exported?: unknown; error?: string };
    const rows = Array.isArray(out?.exported) ? out.exported as Record<string, unknown>[] : [];
    const exported = rows.filter(f => f && f.doi).map(f => ({ doi: String(f.doi).toLowerCase(), id: String(f.id || ""),
      pubpeerUrl: f.pubpeerUrl ? normalisePubpeerUrl(String(f.pubpeerUrl)) : null }));
    return NextResponse.json({ exported, enabled: true, ...(out?.error ? { error: out.error } : {}) });
  } catch (e) {
    return NextResponse.json({ exported: [], enabled: true, error: `Could not read the website's findings: ${errMsg(e)}` });
  }
}

/** Add a copy-paste finding to the website's findings pages through the findings
 *  publisher (`findings_publisher.data_finding`): a one-line finding, optional
 *  longer text (Markdown), any number of images (PNG, each with a caption) and an
 *  optional PubPeer link. The images go to the publisher's image store, the paper
 *  is recorded as shown, and the site snapshot in the local website checkout is
 *  rewritten. Committing and deploying stay with the person.
 *  A paper already shown is refused (409, code "exists") unless `replace` names it. */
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
  const details = field("details").replace(/\r\n?/g, "\n");
  const submitted = field("submitted");
  const displayFrom = field("displayFrom");
  // Who wrote the finding's text: "Written by <name>." on the website card (Dan, 2026-12-07).
  const writtenBy = field("writtenBy").replace(/\s+/g, " ").slice(0, 80);
  const rawUrl = field("pubpeerUrl");
  const pubpeerUrl = rawUrl ? normalisePubpeerUrl(rawUrl) : null;
  const images = form.getAll("image");
  const captions = form.getAll("caption").map(c => typeof c === "string" ? c.trim() : "");
  if (!project || !dir) return fail("project and dir required");
  // The website card: one this review project may add to; empty means "the card that already
  // has the paper, else the first" (the publisher picks).
  const cards = websiteCards(project);
  const card = field("websiteProject");
  if (card && !cards.includes(card)) return fail(`Papers of ${project} cannot be added to the website card "${card}".`);
  const scoped = await guard(req, { project }); if (scoped) return scoped;
  if (!publisherDir()) return fail(NO_PUBLISHER, 404);
  if (rawUrl && !pubpeerUrl) return fail("That is not a PubPeer publication link (https://pubpeer.com/publications/…).");
  // An empty one-line finding keeps the paper's current one; the publisher refuses it for a
  // paper that has none (Dan, 2026-12-11).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(submitted)) return fail("The date must be YYYY-MM-DD.");
  if (displayFrom && !/^\d{4}-\d{2}-\d{2}$/.test(displayFrom)) return fail("The display date must be YYYY-MM-DD.");
  if (images.length > MAX_IMAGES) return fail(`At most ${MAX_IMAGES} images.`);
  const pngs: { bytes: Uint8Array; ext: "png" | "gif"; width: number; height: number; caption: string }[] = [];
  for (const [i, image] of images.entries()) {
    if (!(image instanceof Blob) || image.size > MAX_PNG_BYTES) return fail(`Image ${i + 1} is missing or over 25 MB.`);
    const bytes = new Uint8Array(await image.arrayBuffer());
    // PNG, or a GIF kept as a GIF so an animation still plays on the website.
    const size = websiteImageInfo(bytes);
    if (!size) return fail(`Image ${i + 1} is not a PNG or GIF.`);
    pngs.push({ bytes, ...size, caption: captions[i] || "" });
  }

  let paperDir: string;
  try {
    const target = await workbench("reveal_target", { project, dir });
    paperDir = String(target.directory);
  } catch (e) { return fail(`Could not find the paper folder: ${errMsg(e)}`, 404); }
  const marker = embargoMarker(paperDir);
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

  if (marker) {
    try {
      fs.appendFileSync(path.join(path.dirname(marker), OVERRIDE_LOG),
        overrideLine({ project, dir, doi, website_id: doi, marker }));
    } catch (e) { return fail(`Could not record the embargo override, so nothing was published: ${errMsg(e)}`, 500); }
  }
  const who = (identity(req)?.name || field("reviewer")).replace(/[\r\n]+/g, " ").slice(0, 80);
  const replace = field("replace");
  const tools = await findingTools(paperDir, dataComponent(project));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "add-data-finding-"));
  let out: { id?: string; doi?: string; project?: string; page?: string; images?: string[]; display_from?: string | null; replaced?: boolean; exists?: string;
    refused?: string; error?: string; snapshot_error?: string };
  try {
    const entryPath = path.join(tmp, "entry.json");
    const files = pngs.map((p, i) => { const f = path.join(tmp, `image-${i + 1}.${p.ext}`); fs.writeFileSync(f, p.bytes); return f; });
    fs.writeFileSync(entryPath, JSON.stringify({ doi, citation, summary, details_md: details || null,
      pubpeerUrl, submitted, display_from: displayFrom || null, written_by: writtenBy || null, tools,
      images: pngs.map(p => ({ width: p.width, height: p.height, caption: p.caption || null,
        // No caption: the publisher's default description for the card.
        alt: p.caption || null })) }));
    out = await publisherJson("data_finding", ["add", entryPath, ...files, "--who", who, "--project", card || cards.join(","),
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
    id: out.id, doi, card: out.project ?? null, website: websiteDir(), page: out.page, images: out.images, displayFrom: out.display_from ?? null,
    ...(out.replaced ? { replaced: true } : {}), ...(marker ? { embargoOverridden: marker } : {}),
    ...(out.snapshot_error ? { snapshotError: out.snapshot_error } : {}),
  });
}
