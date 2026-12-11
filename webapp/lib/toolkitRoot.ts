import fs from "node:fs";
import path from "node:path";

/** Where the toolkit checkout is, and whether it is new enough.
 *
 *  The webapp lives in the toolkit's `webapp/` folder, so the toolkit is
 *  normally the parent folder (Dan, 2026-12-11: the 2026-12-05 move to its
 *  own repository was abandoned). It is still looked up, so a webapp started
 *  elsewhere (a worktree, `METASCIENCE_TOOLKIT_ROOT`) finds it, and one that
 *  cannot find a toolkit says so instead of running Python from the wrong
 *  place.
 *
 *  A leaf module (node built-ins only), so `settings.ts` and `python.ts` can
 *  both use it. */

/** The toolkit's repository name, as checked out beside this one. */
export const TOOLKIT_REPO = "forensic-metascience-ai-toolkit";
const PACKAGE = "forensic_metascience_ai_toolkit";

/** The oldest toolkit this webapp works with: the first whose Python side
 *  finds the webapp as a sibling (`webapp_location.py`). Raise it whenever the
 *  webapp starts to need something newer from the workbench service. */
export const TOOLKIT_MIN_VERSION = "1.102.0";

const isToolkit = (dir: string) => fs.existsSync(path.join(dir, "src", PACKAGE, "__init__.py"));

let cached: { key: string; root: string } | null = null;

/** The toolkit checkout the bridge runs against: `METASCIENCE_TOOLKIT_ROOT`
 *  (a hosted deployment, a worktree, a webapp started from elsewhere), else
 *  the parent folder when this webapp still sits inside the toolkit, else the
 *  sibling checkout. Throws, naming where it looked, when none is a toolkit. */
export function toolkitRoot(): string {
  const configured = process.env.METASCIENCE_TOOLKIT_ROOT;
  if (configured) return path.resolve(configured);
  const cwd = process.cwd();
  if (cached?.key === cwd) return cached.root;
  const parent = path.resolve(cwd, "..");
  const sibling = path.join(parent, TOOLKIT_REPO);
  const root = [parent, sibling].find(isToolkit);
  if (!root) {
    throw new Error(
      `No toolkit checkout found: looked for src/${PACKAGE} in ${parent} and ${sibling}. ` +
      `Check out ${TOOLKIT_REPO} beside this webapp, or set METASCIENCE_TOOLKIT_ROOT.`);
  }
  cached = { key: cwd, root };
  return root;
}

/** `__version__` as declared in the toolkit's one version file; null when it
 *  cannot be read (an installed-only toolkit, a moved file). */
export function toolkitVersion(root: string = toolkitRoot()): string | null {
  try {
    const text = fs.readFileSync(path.join(root, "src", PACKAGE, "version.py"), "utf-8");
    return /^__version__\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? null;
  } catch { return null; }
}

/** -1, 0, 1 for dotted release numbers; non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0), pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The sentence to show when the toolkit is older than this webapp needs;
 *  null when it is new enough or its version cannot be read. */
export function toolkitTooOld(version: string | null = toolkitVersion(), min: string = TOOLKIT_MIN_VERSION): string | null {
  if (!version || compareVersions(version, min) >= 0) return null;
  return `This webapp needs toolkit ${min} or newer; the checkout at ${toolkitRoot()} is ${version}. Update the toolkit.`;
}
