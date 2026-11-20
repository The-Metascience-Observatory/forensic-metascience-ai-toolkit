"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

/** The project name, in the top bar beside the platform's name, on every page
 *  under /project/<name>; then the grouping subfolder (likely_innocent/,
 *  screen_artefacts/) chosen in the papers list (`?group=`) or carried by a
 *  review opened from it (`?folder=`). The top level and "All" name none. */
export function ProjectCrumb() {
  const m = /^\/project\/([^/]+)/.exec(usePathname() || "");
  const params = useSearchParams();
  const sub = params?.get("folder") || params?.get("group") || "";
  if (!m) return null;
  let project = m[1];
  try { project = decodeURIComponent(project); } catch { /* keep the raw segment */ }
  return (
    <span data-project-crumb style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <span aria-hidden="true" style={{ color: "var(--muted)" }}>|</span>
      <Link href={`/project/${encodeURIComponent(project)}`}
            style={{ fontWeight: 600, color: "color-mix(in srgb, var(--accent) 70%, var(--fg))" }}>
        {project} project
      </Link>
      {sub && sub !== "top" && (
        <span data-subfolder-crumb style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span aria-hidden="true" style={{ color: "var(--muted)" }}>|</span>
          <span style={{ whiteSpace: "nowrap" }}>
            {/* Not a folder: top-level papers the triage has not reached yet. */}
            {sub === "awaiting_triage" ? "awaiting triage" : `subfolder: ${sub}`}
          </span>
        </span>
      )}
    </span>
  );
}
