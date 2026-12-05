"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProjectTable } from "./ProjectTable";
import { ProjectTabs } from "./ProjectTabs";
import type { Paper } from "@/lib/types/catalog";
import type { SortState } from "@/lib/projectTableSort";

/** Rows per request (the service caps a page at 100). */
export const PAGE = 50;
/** Infinite scroll stops here; past it, search or sort to narrow. */
export const MAX_ROWS = 1000;
/** Rows per request when the refresh re-reads what is loaded (the service maximum). */
export const REFRESH_CHUNK = 100;
/** Search waits this long after the last keystroke. */
export const SEARCH_DEBOUNCE_MS = 300;

/** Papers per grouping folder (`name` null = the top level); empty when
 *  the project files no paper in a group. */
export type FolderGroup = { name: string | null; n: number };
/** One choice of the model-review selector (a paper folder's `copy_review.json`
 *  verdict); the service sends none when no paper has a review. */
export type ReviewOption = { value: string; label: string; n: number };
type PapersReply = { papers: Paper[]; pagination: { total: number }; groups?: FolderGroup[]; reviews?: ReviewOption[] };

/** Label for a grouping folder in the selector. */
export function groupLabel(name: string | null): string {
  return name == null ? "Top level" : name.replace(/_/g, " ");
}

/** The project's papers: the first 50 load at once and more load in 50s as
 *  the reader nears the bottom, up to 1,000. The 30-second refresh (and
 *  focus) re-reads every loaded row in one go, so rows never mix two
 *  revisions of the list. A new search or sort starts again from the top,
 *  keeping the current rows on screen until its first page arrives. */
export function PapersPage({ project, initialGroup, initialReview }: {
  project: string; initialGroup?: string; initialReview?: string;
}) {
  const [papers, setPapers] = useState<Paper[]>([]),
    [total, setTotal] = useState(0),
    [input, setInput] = useState(""),
    [q, setQ] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [reloading, setReloading] = useState(false);
  const [sort, setSort] = useState<SortState | null>({ key: "findings", dir: "desc" });
  // Triage sorts file papers into grouping folders (likely_innocent/,
  // screen_artefacts/): the list opens on the top level, the papers still
  // to look at. In a project without groups "top" is every paper.
  // The choice is kept in the address (`?group=`), so the top bar names the
  // subfolder and coming back to the list reopens the same folder.
  const [group, setGroupState] = useState(initialGroup ?? "top"),
    [groups, setGroups] = useState<FolderGroup[]>([]);
  const setGroup = useCallback((g: string) => {
    setGroupState(g);
    const url = new URL(window.location.href);
    url.searchParams.set("group", g);
    // Null state: Next.js then syncs useSearchParams (the top bar) with it.
    window.history.replaceState(null, "", url.toString());
  }, []);
  // Model-review filter ("" = every paper), kept in the address as `?review=`.
  const [review, setReviewState] = useState(initialReview ?? ""),
    [reviews, setReviews] = useState<ReviewOption[]>([]);
  const setReview = useCallback((v: string) => {
    setReviewState(v);
    const url = new URL(window.location.href);
    if (v) url.searchParams.set("review", v);
    else url.searchParams.delete("review");
    window.history.replaceState(null, "", url.toString());
  }, []);
  const rows = useRef<Paper[]>([]);
  rows.current = papers;
  // A generation per (project, search, sort): replies from an older one are
  // dropped, and only a request of the CURRENT generation blocks another.
  const generation = useRef(0);
  const busy = useRef(0);
  // True from a new (search, sort) until its first page lands: the rows on
  // screen belong to the previous list, so nothing may be appended to them.
  const fresh = useRef(true);
  const sentinel = useRef<HTMLDivElement>(null);
  const pageEl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ(input), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [input]);

  const fetchPage = useCallback(
    async (offset: number, signal?: AbortSignal, size: number = PAGE) => {
      const params = new URLSearchParams({
        method: "papers", project, offset: String(offset), limit: String(size), q,
        sort: sort?.key || "findings", direction: sort?.dir || "desc", group, review,
      });
      const r = await fetch(`/api/workbench?${params}`, { signal });
      const b = await r.json();
      if (!r.ok) throw new Error(b.error);
      return b as PapersReply;
    },
    [project, q, sort, group, review],
  );

  useEffect(() => {
    const controller = new AbortController();
    const mine = ++generation.current;
    fresh.current = true;
    setReloading(true);
    const refresh = async () => {
      if (document.hidden || busy.current === mine) return;
      busy.current = mine;
      try {
        // A fresh list reads one page; a refresh re-reads every loaded row,
        // 100 per request, trimmed back to what was loaded.
        const n = fresh.current ? PAGE : Math.min(MAX_ROWS, Math.ceil(Math.max(PAGE, rows.current.length) / PAGE) * PAGE);
        const size = fresh.current ? PAGE : REFRESH_CHUNK;
        const offsets = Array.from({ length: Math.ceil(n / size) }, (_, i) => i * size);
        const pages = await Promise.all(offsets.map((o) => fetchPage(o, controller.signal, size)));
        if (generation.current !== mine) return;
        if (fresh.current && pageEl.current) pageEl.current.scrollTop = 0;
        fresh.current = false;
        setPapers(pages.flatMap((p) => p.papers).slice(0, n));
        setTotal(pages[pages.length - 1].pagination.total);
        setGroups(pages[pages.length - 1].groups || []);
        setReviews(pages[pages.length - 1].reviews || []);
        setReloading(false);
        setError("");
      } catch (e) {
        if ((e as Error).name !== "AbortError" && generation.current === mine) {
          setError(String(e));
          setReloading(false);
        }
      } finally {
        if (busy.current === mine) busy.current = 0;
      }
    };
    refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [fetchPage]);

  const limit = Math.min(total, MAX_ROWS);
  const hasMore = papers.length > 0 && papers.length < limit;

  const loadMore = useCallback(async () => {
    const mine = generation.current;
    const offset = rows.current.length;
    if (fresh.current || busy.current === mine || offset === 0 || offset >= limit) return;
    busy.current = mine;
    setLoading(true);
    try {
      const page = await fetchPage(offset);
      if (generation.current !== mine) return;
      // Append only onto the rows this page continues; a refresh that landed
      // in between already replaced them.
      setPapers((cur) => (cur.length === offset ? [...cur, ...page.papers].slice(0, MAX_ROWS) : cur));
      setTotal(page.pagination.total);
      setError("");
    } catch (e) {
      if (generation.current === mine) setError(String(e));
    } finally {
      if (busy.current === mine) busy.current = 0;
      setLoading(false);
    }
  }, [fetchPage, limit]);

  // Re-observed after every batch: a batch too short to push the sentinel
  // out of view must still trigger the next one.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || reloading || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore();
    }, { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, reloading, loadMore, papers.length]);

  return (
    <div className="page" ref={pageEl}>
      <Link href="/">← projects</Link>
      {/* The project name is in the top bar; no title repeats it here. */}
      <ProjectTabs project={project} active="findings" />
      <label>
        Search{" "}
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="title, DOI, or folder (10.1007--s004010050748)"
          aria-label="Search papers by title, DOI, or folder name"
          style={{ minWidth: 280 }}
        />
      </label>{" "}
      {groups.length > 0 && (
        <label>
          Folder{" "}
          <select value={group} onChange={(e) => setGroup(e.target.value)} data-folder-group-select
                  aria-label="Show the papers of one grouping folder">
            {groups.map((g) => (
              <option key={g.name ?? ""} value={g.name ?? "top"}>
                {groupLabel(g.name)} ({g.n})
              </option>
            ))}
            <option value="">All ({groups.reduce((a, g) => a + g.n, 0)})</option>
          </select>
        </label>
      )}{" "}
      {reviews.length > 0 && (
        <label>
          Model review{" "}
          <select value={review} onChange={(e) => setReview(e.target.value)} data-model-review-select
                  aria-label="Show the papers with one model-review verdict">
            {/* High-confidence leads are a subset of "worth investigating". */}
            <option value="">All ({reviews.reduce((a, o) => a + (o.value === "lead_high" ? 0 : o.n), 0)})</option>
            {reviews.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label} ({o.n})
              </option>
            ))}
          </select>
        </label>
      )}{" "}
      <span data-papers-count>{papers.length} of {total}</span>
      {error && <p role="alert">{error}</p>}
      <div aria-busy={reloading} style={reloading && papers.length ? { opacity: 0.6 } : undefined}>
        <ProjectTable project={project} papers={papers} onSortChange={setSort}
                      folderGroup={groups.length > 0 && group ? group : null} />
      </div>
      <div ref={sentinel} style={{ padding: "12px 0" }} className="muted">
        {hasMore && (
          <button type="button" disabled={loading || reloading} onClick={loadMore}>
            {loading ? "Loading…" : `Load ${Math.min(PAGE, limit - papers.length)} more`}
          </button>
        )}
        {!hasMore && total > MAX_ROWS && papers.length >= MAX_ROWS && (
          <span data-papers-cap>
            Showing the first {MAX_ROWS.toLocaleString()} of {total.toLocaleString()} papers. Search or sort to
            find others.
          </span>
        )}
      </div>
    </div>
  );
}
