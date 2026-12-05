import fs from "node:fs";
import path from "node:path";

import { pyModuleJson } from "@/lib/python";
import { websiteDir } from "@/lib/websiteDir";

/** The optional outreach publisher: the Metascience Observatory keeps its
 *  findings website's publishing code (which findings it shows, the PubPeer
 *  and email marks, the site snapshot) in its website repo, as the Python
 *  package `publisher/findings_publisher`. The toolkit does not ship it.
 *
 *  Where that package is found beside this checkout (lib/websiteDir.ts), the
 *  website buttons appear: "add to website", "Mark email sent", "Mark PubPeer
 *  done", and a draft marked sent is recorded there. Everywhere else they are
 *  hidden and their routes answer 404. Server-only (reads the filesystem). */
export function publisherDir(): string | null {
  const dir = path.join(websiteDir(), "publisher");
  return fs.existsSync(path.join(dir, "findings_publisher", "__init__.py")) ? dir : null;
}

export const NO_PUBLISHER = "This webapp is not connected to a findings publisher, so there is nothing to record this in.";

/** Run `findings_publisher.<mod>` with the publisher on PYTHONPATH. */
export function publisherJson(mod: string, args: string[], opts: { timeoutMs?: number } = {}): Promise<unknown> {
  const dir = publisherDir();
  if (!dir) return Promise.reject(new Error(NO_PUBLISHER));
  return pyModuleJson(`findings_publisher.${mod}`, args, { ...opts, paths: [dir] });
}
