"use client";

import { useEffect, useState } from "react";
import { DEFAULT_FILTER, paperFilter, readFilter } from "@/lib/images/filters";
import type { Filter } from "@/lib/types/images";

// v4: the default now includes unscreened candidates; a saved v3 default hid them.
const FILTER_KEY = "metascience.images.filter.v4";

/** The queue's filter: React state restored from `localStorage` per project
 *  and run selection, and written back on every change. `onRestore` runs when
 *  the key changes (a new project or run), before the saved filter is read, so
 *  the queue can reset its cursor and scroll position. `filterLoaded` names
 *  the key whose saved filter is in state; the feed waits for it. `paper`
 *  (the `?paper=` link) replaces the saved filter with `paperFilter` and
 *  saves it, so the item pages' j/k walk the same list; `onPaperApplied`
 *  then drops the parameter so a reload keeps whatever the reviewer changed. */
export function useQueueFilters(project: string, selection: string, onRestore: () => void,
  paper?: string | null, onPaperApplied?: () => void): {
  filter: Filter; filterKey: string; filterLoaded: string | null; updateFilter: (next: Partial<Filter>) => void;
} {
  const filterKey = `${FILTER_KEY}.${project}.${selection}`;
  const [filter, setFilter] = useState<Filter>(DEFAULT_FILTER);
  const [filterLoaded,setFilterLoaded]=useState<string | null>(null);
  useEffect(() => {
    onRestore();
    if (paper) {
      const f = paperFilter(paper);
      try { window.localStorage.setItem(filterKey, JSON.stringify(f)); } catch { /* fine */ }
      setFilter(f); setFilterLoaded(filterKey);
      onPaperApplied?.();
      return;
    }
    setFilter(readFilter(filterKey)); setFilterLoaded(filterKey);
  }, [filterKey, onRestore, paper, onPaperApplied]);

  function updateFilter(next: Partial<Filter>) {
    const f = { ...filter, ...next };
    setFilter(f);
    try { window.localStorage.setItem(filterKey, JSON.stringify(f)); } catch { /* fine */ }
  }

  return { filter, filterKey, filterLoaded, updateFilter };
}
