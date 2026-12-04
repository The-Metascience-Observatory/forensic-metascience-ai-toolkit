"use client";
import { useEffect, useState } from "react";
import { getJson } from "@/lib/getJson";
import { filterQuery, paperFilter } from "@/lib/images/filters";
import { imagePdfBoxes, type ImagePdfBox } from "@/lib/imagePdfBoxes";
import { paperPdfBoxes, withOrientationMarkers } from "@/lib/paperPdfBoxes";
import { mediaUrl, type Feed, type Item } from "@/app/images/lib";
import { prefetchItem } from "@/app/images/useFeed";

type State = { key: string; boxes: ImagePdfBox[]; findings: number; error: string | null; loading: boolean };

function decodedSize(src: string): Promise<[number, number] | null> {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve([image.naturalWidth, image.naturalHeight]);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/** Every finding of the open item's paper, as PDF boxes coloured per pair
 *  (`paperPdfBoxes`). The list is the queue's own "(k/N)" filter
 *  (`paperFilter`), kept to findings OWNED by that folder (the search is a
 *  substring); each one's geometry is its compact record, and its panels are
 *  decoded for the pixel frame the measurements are in, as on its own page.
 *  The open item uses the boxes already computed for it (its decoded sizes and
 *  printed orientation). Off: nothing. */
export function usePaperPdfBoxes(project: string, run: string, item: Item, own: ImagePdfBox[],
                                 ownSizes: ([number, number] | null)[], enabled: boolean) {
  const dir = item.paper?.dir || "";
  const key = enabled && dir ? JSON.stringify([project, run, dir]) : "";
  const [state, setState] = useState<State | null>(null);
  // The open item's boxes change with its decoded sizes; keep the latest
  // without refetching the siblings.
  const [others, setOthers] = useState<{ key: string; byFinding: Map<string, ImagePdfBox[]> } | null>(null);

  useEffect(() => {
    if (!key) return;
    let live = true;
    setState({ key, boxes: [], findings: 0, error: null, loading: true });
    (async () => {
      const query = new URLSearchParams({
        project, run, component: "image_forensics", ...filterQuery(paperFilter(dir)),
        offset: "0", limit: "100", facets: "none",
      });
      const feed = (await getJson<{ feed: Feed }>(`/api/images?${query}`)).feed;
      const ids = [...new Set((feed.items || []).filter(it => it.paper?.dir === dir).map(it => it.id))];
      const byFinding = new Map<string, ImagePdfBox[]>();
      await Promise.all(ids.map(async id => {
        const sib = await prefetchItem(project, run, id);
        if (!sib) return;
        const sizes = await Promise.all(sib.panels.map(p => p.image ? decodedSize(mediaUrl(project, p.paper_dir, p.image)) : null));
        byFinding.set(id, withOrientationMarkers(sib, imagePdfBoxes(sib, sizes), sizes));
      }));
      if (!live) return;
      setOthers({ key, byFinding });
      setState({ key, boxes: [], findings: ids.length, error: null, loading: false });
    })().catch(e => { if (live) setState({ key, boxes: [], findings: 0, error: String(e instanceof Error ? e.message : e), loading: false }); });
    return () => { live = false; };
  // item.id is deliberately absent: moving between findings of one paper keeps the set.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!key || state?.key !== key) return { boxes: [] as ImagePdfBox[], findings: 0, loading: !!key, error: null };
  const all = new Map(others?.key === key ? others.byFinding : []);
  all.set(item.id, withOrientationMarkers(item, own, ownSizes)); // the open finding, from its own page's computation
  return { boxes: state.loading ? [] : paperPdfBoxes(all), findings: Math.max(state.findings, all.size), loading: state.loading, error: state.error };
}
