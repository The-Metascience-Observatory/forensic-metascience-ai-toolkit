import "server-only";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

import { errMsg } from "@/lib/err";
import { IMAGE_URL, PAGE_ID, entryForEdit, pageIdForDoi } from "@/lib/publishedEntry";
import { pyJson } from "@/lib/python";
import { websiteDir } from "@/lib/websiteDir";
import { workbench } from "@/lib/workbench";

/** Reading a published website entry back for editing, shared by the image
 *  and copy-paste "add to website" routes (Dan, 2026-12-04). */

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });
const pageFile = (id: string) => path.join(websiteDir(), "data", "forensic_findings", "papers", `${id}.json`);

/** The page id of a review folder: the folder name when the website has a page
 *  by that name (image folders are named by DOI), else from the paper's DOI,
 *  read offline as "add to website" reads it. */
async function pageIdFor(project: string, dir: string, component?: string): Promise<string | null> {
  const base = path.basename(dir);
  if (PAGE_ID.test(base) && fs.existsSync(pageFile(base))) return base;
  try {
    const target = await workbench("reveal_target", { project, dir, ...(component ? { component } : {}) });
    const local = await pyJson(["fetch-metadata", "--offline", String(target.directory)], { timeoutMs: 60_000 }) as Record<string, unknown>;
    const doi = String(local?.doi || "").trim();
    return doi ? pageIdForDoi(doi) : null;
  } catch { return null; }
}

/** The paper's entry on the website as the form edits it; 404 when the
 *  paper is not on the website. `projects` picks the entry (the card). */
export async function publishedEntryResponse(project: string, dir: string, projects: string[], component?: string) {
  if (!project || !dir) return fail("project and entry (the paper folder) required");
  const id = await pageIdFor(project, dir, component);
  if (!id || !PAGE_ID.test(id)) return fail("This paper has no DOI on record, so it has no website page.", 404);
  let json: Record<string, unknown>;
  try { json = JSON.parse(fs.readFileSync(pageFile(id), "utf8")); }
  catch { return fail("This paper is not on the website.", 404); }
  const entry = entryForEdit(json, projects);
  if (!entry || !projects.includes(entry.project)) return fail("This paper is on the website, but not on a card this form adds to.", 404);
  return NextResponse.json(entry, { headers: { "cache-control": "no-store" } });
}

/** One published finding image, byte for byte (a GIF stays a GIF; an
 *  unchanged image re-sent is the same file in the store). */
export async function publishedImageResponse(src: string) {
  if (!IMAGE_URL.test(src)) return fail("Only the website's own finding images can be fetched.");
  try {
    const r = await fetch(src, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) return fail(`The image store answered ${r.status}.`, 502);
    return new NextResponse(await r.arrayBuffer(), { headers: {
      "content-type": src.endsWith(".gif") ? "image/gif" : "image/png", "cache-control": "private, max-age=3600" } });
  } catch (e) { return fail(`The image could not be fetched: ${errMsg(e)}`, 502); }
}
