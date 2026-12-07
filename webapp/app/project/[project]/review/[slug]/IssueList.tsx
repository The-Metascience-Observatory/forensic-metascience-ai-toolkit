"use client";

import { WriteLock } from "@/app/components/WriteLock";
import type { Issue, IssueGroup, IssueReview, ReviewState } from "@/lib/types/review";
import { Fragment, useEffect, useState, useRef, type ReactNode } from "react";

import { displayName, legacyToNine, sev9Color, sev9Label } from "@/lib/constants.gen";
import { SEV_COLOR } from "@/lib/severity";
import { highlightJumps, passageKey, STEPPER_AT, type Target } from "@/lib/targets";
import { decisionColumnsFor } from "@/lib/decisions";
import { CopyButton } from "./CopyButton";
import { renderEvidence } from "./evidence";

/** How the tool tag was established (`review_issues.finding_tool`). Only the
 *  first two mean a recorded tool run backs the row; a technique label is the
 *  analyst naming a tool it did not (recordably) call, and is drawn dashed. */
const TOOL_SOURCE_TITLE: Record<string, string> = {
  tool_verdict: "Triggered by this tool: its validated verdict is joined to the finding.",
  tool_call: "Triggered by this tool: the recorded call behind the finding.",
  technique: "Labelled with this tool's technique, but no recorded call of it backs the finding.",
  model_judgement: "No tool backs this finding: the analyst's own reading.",
  component: "Found by this detector.",
  not_recorded: "Not recorded in this cached summary yet; it fills in on the next sync.",
};

function ToolBadge({ tool, source }: { tool?: string | null; source?: string }) {
  if (!source) return null;
  const backed = source === "tool_verdict" || source === "tool_call" || source === "component";
  return (
    <span className="pill" data-tool-badge={source}
          title={TOOL_SOURCE_TITLE[source] || undefined}
          style={{
            fontFamily: backed || source === "technique" ? "monospace" : undefined,
            borderStyle: source === "technique" ? "dashed" : undefined,
            color: backed ? undefined : "var(--muted)",
          }}>
      {source === "not_recorded" ? "tool not recorded" : displayName(tool)}
    </span>
  );
}

const HIDE_KEY = "metascience.hideBelowSev";

function sevNine(iss: Issue): number | null {
  if (typeof iss.severity_9 === "number") return iss.severity_9;
  return legacyToNine(iss.severity);
}

/** Live workbench `paper()` sends `{kind:'database', status, detail}`.
 *  The nested `database.state` shape is the older disk-era payload. */
export interface IssueSource {
  kind?: string;
  status?: string;
  detail?: string | null;
  execution_id?: string | null;
  database?: {
    state: "hit" | "miss" | "unavailable" | null;
    detail: string | null;
    runs?: { label: string; corpus: string | null; name: string | null;
            matched_by: "dir" | "doi" | null; analysed_at: string | null;
            pipeline_version: string | null; verdict: string | null;
            paper_severity: number | null; n_findings: number }[];
  } | null;
}

function emptyMessage(source?: IssueSource | null): string {
  if (source?.detail) return source.detail;
  const db = source?.database;
  if (source?.kind === "database" && !db?.state) {
    return "No reviewable issues in the synchronized catalog for this selection.";
  }
  const lead = "No reviewable issues on disk";
  if (!db || !db.state) {
    return `${lead}, and the findings database was not consulted.`;
  }
  if (db.state === "unavailable") {
    return `${lead}, and the findings database could not be reached` +
      ` (${db.detail || "no detail"}). Findings pushed from another machine` +
      " may exist there.";
  }
  if (db.state === "miss") {
    return `${lead}, and the findings database has no run for this paper.`;
  }
  return `${lead}; the findings database has a run but every row is` +
    " image/text-track or non-problem.";
}

/** One group's header: tool, place, count, worst severity. Click to open. */
function GroupHeader({ group, open, onOpen, tools }: {
  group: IssueGroup; open: boolean; onOpen: () => void;
  /** Shown under the header while the group is closed (the figure screenshot). */
  tools?: ReactNode;
}) {
  return (
    <div data-group-header={group.id} onClick={onOpen}
         style={{
           display: "flex", flexWrap: "wrap", gap: 6, alignItems: "baseline", cursor: "pointer",
           padding: "6px 8px", background: "var(--panel)",
           borderLeft: `3px solid ${typeof group.severity_9 === "number"
             ? sev9Color(group.severity_9) : "var(--line)"}`,
         }}>
      <span className="muted" style={{ fontSize: 11 }}>{open ? "▾" : "▸"}</span>
      <strong style={{ flex: 1, fontSize: 13 }}>
        {group.n} {group.tool === group.family && group.tool !== undefined
          ? `${displayName(group.family)}-family` : displayName(group.tool)} findings · {group.unit}
      </strong>
      <span className="pill" style={{ fontFamily: "monospace" }}>{displayName(group.tool)}</span>
      {typeof group.severity_9 === "number" && (
        <span className="pill" style={{ color: sev9Color(group.severity_9) }}
              title="the worst severity in this group">
          {sev9Label(group.severity_9)}{group.provisional ? "*" : ""}
        </span>
      )}
      {tools && (
        <div style={{ flexBasis: "100%", display: "flex", flexWrap: "wrap", gap: 6, cursor: "default" }}
             onClick={(e) => e.stopPropagation()} data-group-tools>
          {tools}
        </div>
      )}
    </div>
  );
}

/** One place at a time, for a finding with more places than buttons fit. */
function Stepper({ jumps, focusKey, onJump }: {
  jumps: { label: string; target: Target }[];
  focusKey: string | null;
  onJump?: (t: Target) => void;
}) {
  const k = Math.max(0, jumps.findIndex((j) => passageKey(j.target) === focusKey));
  const go = (d: number) => onJump?.(jumps[(k + d + jumps.length) % jumps.length].target);
  const t = jumps[k]?.target;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 11 }}
         onClick={(e) => e.stopPropagation()} data-cell-stepper>
      <button type="button" onClick={() => go(-1)} style={{ fontSize: 11 }}>‹</button>
      <span>{k + 1} of {jumps.length}</span>
      <button type="button" onClick={() => go(1)} style={{ fontSize: 11 }}>›</button>
      {t?.label && <span className="muted mono">{t.label}</span>}
    </div>
  );
}

export function IssueList({ issues, at, review, onFocus, onSave, locById, onJump,
  focusTargetId, preferredSurface, source, grouped, onGrouped, figureTool, groupFigureTool, readOnly = false }: {
  issues: Issue[];
  at: number;
  review: ReviewState | null;
  onFocus: (i: number) => void;
  onSave: (patch: Record<string, unknown>) => void;
  /** A view-only account: the decision ticks show what was recorded and
   *  cannot be changed. */
  readOnly?: boolean;
  locById?: Map<string, { targets?: Target[] }>;
  onJump?: (t: Target) => void;
  focusTargetId?: string | null;
  preferredSurface?: "pdf" | "xml" | "sheet" | null;
  source?: IssueSource | null;
  /** Group Findings (server-side groups; see lib/findingGroups.ts). */
  grouped?: boolean;
  onGrouped?: (on: boolean) => void;
  /** Per-finding tools shown on the open finding (the PDF figure screenshot). */
  figureTool?: (iss: Issue, targets: Target[]) => ReactNode;
  /** The same for a closed group, given its findings. */
  groupFigureTool?: (groupId: string, members: Issue[]) => ReactNode[];
}) {
  const [hideBelow, setHideBelow] = useState(0);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // Nothing is expanded until the reader picks a finding: a click, or the
  // focus moving off the first row (keys, a linked `?finding=`).
  const [engaged, setEngaged] = useState(false);
  const firstAt = useRef(at);
  useEffect(() => { if (at !== firstAt.current) setEngaged(true); }, [at]);
  const focus = (i: number) => { setEngaged(true); onFocus(i); };
  useEffect(() => {
    try {
      const n = Number(window.localStorage.getItem(HIDE_KEY));
      if (Number.isFinite(n) && n >= 0 && n <= 7) setHideBelow(n);
    } catch { /* storage may be unavailable */ }
  }, []);
  const setHide = (n: number) => {
    setHideBelow(n);
    try { window.localStorage.setItem(HIDE_KEY, String(n)); } catch { /* ok */ }
  };
  if (!issues.length) {
    return (
      <p className="muted">
        {emptyMessage(source)} That is not a clean paper — nothing was
        recorded to review.
      </p>
    );
  }
  // A row hides only when its severity is KNOWN and below the bar; a row
  // with no ladder value never hides (absence is not "low"), and the row
  // the keyboard is on always shows so arrow-walking cannot vanish.
  const entries = issues.map((iss, i) => ({ iss, i }));
  const isHidden = (iss: Issue, i: number) => {
    if (!hideBelow || i === at) return false;
    const n = sevNine(iss);
    return typeof n === "number" && n < hideBelow;
  };
  // A group is open when the reader opened it or is on one of its findings.
  const atGroup = engaged ? issues[at]?.group?.id as string | undefined : undefined;
  const isOpen = (gid: string) => gid === atGroup || opened.has(gid);
  const toggleGroup = (gid: string, firstIndex: number) => {
    if (isOpen(gid) && gid !== atGroup) {
      setOpened((s) => { const n = new Set(s); n.delete(gid); return n; });
    } else {
      setOpened((s) => new Set(s).add(gid));
      focus(firstIndex);
    }
  };
  const visible = entries.filter(({ iss, i }) => !isHidden(iss, i));
  const nHidden = entries.length - visible.length;
  const headed = new Set<string>();
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8,
                    marginBottom: 8, fontSize: 11 }}
           className="muted">
        <label>
          Hide below{" "}
          <select value={hideBelow}
                  onChange={(e) => setHide(Number(e.target.value))}
                  style={{ fontSize: 11 }}>
            <option value={0}>off</option>
            {[2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>S{n}</option>
            ))}
          </select>
        </label>
        {onGrouped && (
          <label title="One row per tool and table (or page range); open a group to review its findings one by one">
            <input type="checkbox" checked={!!grouped}
                   onChange={(e) => onGrouped(e.target.checked)}
                   data-group-toggle />{" "}
            Group findings
          </label>
        )}
        {nHidden > 0 && (
          <span>
            {nHidden} finding{nHidden === 1 ? "" : "s"} below S{hideBelow} hidden
            {" — "}
            <button type="button" style={{ fontSize: 11 }}
                    onClick={() => setHide(0)}>show all</button>
          </span>
        )}
      </div>
      {/* One continuous list: rows are divided by rules (.finding-list in
          globals.css), not drawn as separate cards. */}
      <div className="finding-list" data-finding-list>
      {visible.map(({ iss, i }) => {
        const gid = iss.group?.id as string | undefined;
        // At the group's first VISIBLE finding: "Hide below" may hide its first.
        const firstShown = !!gid && !headed.has(gid);
        if (gid) headed.add(gid);
        // A closed group offers its findings' figure screenshots (one per
        // page), so they are reachable without opening the group first.
        const groupTools = gid && firstShown && !isOpen(gid) && groupFigureTool
          ? groupFigureTool(gid, entries.filter((e) => e.iss.group?.id === gid).map((e) => e.iss))
          : null;
        const header = gid && firstShown ? (
          <GroupHeader key={`h-${gid}`} group={iss.group as IssueGroup} open={isOpen(gid)}
                       onOpen={() => toggleGroup(gid, i)}
                       tools={Array.isArray(groupTools) && groupTools.length ? groupTools : null} />
        ) : null;
        if (gid && !isOpen(gid)) return header;
        const saved: IssueReview = review?.issues?.[iss.id] || {};
        const focused = engaged && i === at;
        // Columns by the row's producer first (a detector track declares its
        // own vocabulary), else image or numeric by kind.
        const decisionCols = decisionColumnsFor(iss);
        const jumps = focused && onJump
          ? highlightJumps(locById?.get(iss.id)?.targets, preferredSurface)
          : [];
        // The FOCUSED TARGET's passage. Derived from the id alone it was the
        // finding id for every persisted anchor (`<fid>:<passage>:<surface>`),
        // so no button ever showed as current.
        const focusTarget = focusTargetId
          ? (locById?.get(iss.id)?.targets || []).find((t) => t.id === focusTargetId)
          : undefined;
        const focusKey = focusTarget ? passageKey(focusTarget)
          : focusTargetId ? passageKey({ id: focusTargetId }) : null;
        return (
          <Fragment key={iss.id}>
          {header}
          <div className="finding-row" style={gid ? { marginLeft: 12 } : undefined}>
          <article
            // A click toggles the card: open it, or close the open one. Its
            // quote, feedback checkboxes and jump buttons stop the click.
            // Either way the source pane returns to the finding's place
            // (its sheet, after the reviewer browsed other tabs).
            onClick={() => (focused ? (setEngaged(false), onFocus(i)) : focus(i))}
            aria-expanded={focused}
            style={{
              borderLeft: `3px solid ${
                typeof iss.severity_9 === "number"
                  ? sev9Color(iss.severity_9)
                  : SEV_COLOR[iss.severity ?? ""] || "var(--line)"}`,
              padding: 8,
              background: focused ? "var(--focus)" : "transparent",
              // The open finding keeps its accent outline, drawn inside the
              // row so it does not shift the dividers.
              boxShadow: focused ? "inset 0 0 0 1px var(--accent)" : undefined,
              cursor: "pointer",
              opacity: iss.adjudication_action === "discarded" ? 0.65 : 1,
            }}
          >
            <div style={{ display: "flex", gap: 6, alignItems: "baseline" }}>
              <span className="muted" style={{ fontSize: 11 }}>{iss.priority}.</span>
              <strong style={{ flex: 1, fontSize: 13 }}>{iss.title}</strong>
              {/* Every seeded-RNG row has the same detector and is quarantined:
                  on that page both pills say nothing, so they are not shown. */}
              {iss.producer !== "rng_track" && <ToolBadge tool={iss.tool} source={iss.tool_source} />}
              {iss.adjudication_action === "discarded" && (
                <span className="pill" title={iss.adjudication_rationale || undefined}
                      style={{ color: "var(--muted)" }}>discarded</span>
              )}
              {/* A quarantined detector's row is a lead, not a finding of
                  record (findings_v2.md 9.3); the reason is the detector's. */}
              {iss.quarantined && iss.producer !== "rng_track" && (
                <span className="pill" data-quarantined
                      title={iss.quarantine_reason || "quarantined detector signal"}
                      style={{ color: "var(--muted)", borderStyle: "dashed" }}>quarantined</span>
              )}
              {typeof iss.severity_9 === "number" ? (
                <span className="pill"
                      title={iss.severity_is_provisional
                        ? "provisional — the adjudicator did not rank this row"
                        : undefined}
                      style={{ color: sev9Color(iss.severity_9) }}>
                  {sev9Label(iss.severity_9)}
                  {iss.severity_is_provisional ? "*" : ""}
                </span>
              ) : legacyToNine(iss.severity) !== null ? (
                <span className="pill"
                      title="mapped from a legacy 5-level run — not an assigned 1–7"
                      style={{ color: SEV_COLOR[iss.severity ?? ""] || "var(--muted)" }}>
                  {sev9Label(legacyToNine(iss.severity) as number)} (legacy)
                </span>
              ) : (
                <span className="pill" style={{
                  color: SEV_COLOR[iss.severity ?? ""] || "var(--muted)",
                }}>{(iss.severity || iss.kind || "").replace(/_/g, " ")}</span>
              )}
            </div>
            {iss.kind === "image" && iss.location && (
              <p style={{ margin: "8px 0 0", fontSize: 14, fontWeight: 600 }}>
                {iss.location}
              </p>
            )}
            {focused && iss.kind === "image" && Array.isArray(iss.extras?.pages)
              && iss.extras.pages.length > 0 && onJump && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}
                   onClick={(e) => e.stopPropagation()}>
                {iss.extras.pages.map((p: number) => {
                  const loc = locById?.get(iss.id);
                  const t = (loc?.targets || []).find(
                    (x: Target) => x.page === p && x.kind === "pdf_bbox",
                  );
                  if (!t) {
                    return (
                      <span key={p} className="pill" style={{ fontSize: 11 }}>
                        p. {p}
                      </span>
                    );
                  }
                  return (
                    <button key={p} type="button"
                            className={t.id === focusTargetId ? "primary" : undefined}
                            onClick={() => onJump(t)}
                            style={{ fontSize: 11 }}>
                      Open p. {p}
                    </button>
                  );
                })}
              </div>
            )}
            {iss.plain && (
              <p style={{ margin: "6px 0 0", fontSize: 13 }}>{iss.plain}</p>
            )}
            {/* A detector track's own evidence (observed vs generated values,
                replay), by producer; nothing for rows without a renderer. */}
            {focused && renderEvidence(iss)}
            {focused && figureTool && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}
                   onClick={(e) => e.stopPropagation()}>
                {figureTool(iss, locById?.get(iss.id)?.targets || [])}
              </div>
            )}
            {Array.isArray(iss.artefacts) && iss.artefacts[0] && (
              // Every file the finding names, each with its sheets (a copy/paste
              // group can span several sheets and files). No file-type badge:
              // the file name already says it.
              <p className="muted" style={{ fontSize: 11, margin: "4px 0 0" }}>
                {Object.values((iss.artefacts as any[]).reduce((files: Record<string, any[]>, a: any) => {
                  const key = a.relpath || a.basename || "";
                  (files[key] ||= []).push(a);
                  return files;
                }, {})).map((arts: any[], i: number) => {
                  const a = arts[0];
                  const sheets = [...new Set(arts.map((x) => x.sheet).filter(Boolean))];
                  const nCells = arts.every((x) => x.confidence === "cells" && Array.isArray(x.cells))
                    ? arts.reduce((n, x) => n + (x.n_cells ?? x.cells.length), 0) : null;
                  return (
                    <span key={i} style={{ display: "block" }}>
                      {/* Quoted: a file name with spaces reads as one name. */}
                      <span className="mono">&ldquo;{a.basename}&rdquo;</span>
                      {sheets.length ? ` · ${sheets.join(", ")}` : ""}
                      {a.found === false ? " · file not in this folder" : ""}
                      {a.confidence === "file" ? " · cells not recorded" : ""}
                      {nCells != null ? ` · ${nCells} cell(s)` : ""}
                    </span>
                  );
                })}
              </p>
            )}
            {iss.quote && focused && (
              <div onClick={(e) => e.stopPropagation()}>
                <blockquote style={{
                  margin: "6px 0 0", padding: "4px 8px",
                  borderLeft: "2px solid var(--line)", color: "var(--muted)",
                  fontSize: 12,
                }}>“{iss.quote}”</blockquote>
                <CopyButton text={iss.quote} label="Copy quote"
                            title="Copy this quote for a PubPeer comment" />
              </div>
            )}
            {jumps.length > STEPPER_AT && (
              <Stepper jumps={jumps} focusKey={focusKey} onJump={onJump} />
            )}
            {jumps.length >= 2 && jumps.length <= STEPPER_AT && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}
                   onClick={(e) => e.stopPropagation()}>
                {jumps.map((j) => (
                  <button key={j.target.id} type="button"
                          className={passageKey(j.target) === focusKey ? "primary" : undefined}
                          onClick={() => onJump?.(j.target)}
                          style={{ fontSize: 11 }}>
                    {j.label}
                  </button>
                ))}
              </div>
            )}
            {focused && (
              <div className="finding-flags" onClick={(e) => e.stopPropagation()}>
               <WriteLock locked={readOnly}>
                {decisionCols.map((col, ci) => (
                  <div className="finding-flags-col" key={ci}>
                    {col.map(([key, label]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          checked={saved.decision === key}
                          onChange={(e) => onSave({
                            issue_id: iss.id,
                            decision: e.target.checked ? key : null,
                          })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                ))}
                <div className="finding-flags-col">
                  {saved.pubpeer_url && (
                    <a href={saved.pubpeer_url} target="_blank" rel="noreferrer"
                       style={{ fontSize: 11 }}>
                      View on PubPeer
                    </a>
                  )}
                  <label>
                    <input type="checkbox"
                      checked={!!saved.submitted_to_editor}
                      onChange={(e) => onSave({
                        issue_id: iss.id,
                        submitted_to_editor: e.target.checked,
                      })} />
                    submitted to editor
                  </label>
                </div>
               </WriteLock>
              </div>
            )}
            {focused && saved.decision === "correct" && (
              <p className="muted" style={{ fontSize: 11, margin: "4px 0 0" }}>
                labelled Correct before the minor/significant split — pick one
              </p>
            )}
          </article>
          </div>
          </Fragment>
        );
      })}
      </div>
    </div>
  );
}
