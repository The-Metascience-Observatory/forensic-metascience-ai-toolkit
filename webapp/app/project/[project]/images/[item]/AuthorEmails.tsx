"use client";

import { loadPdfjs } from "@/lib/pdfjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPdfReference, mediaUrl, type Item } from "@/app/images/lib";
import { extractEmails, xmlEmails } from "@/lib/emails";

type Found = { dir: string; emails: string[]; source: "PDF" | "XML" } | { dir: string; error: string };

/** A paper with no PDF: its publisher XML, located by the same `source` read
 *  the XML paper pane makes (an archived, hash-verified copy when sealed). */
async function paperXmlEmails(project: string, run: string, dir: string): Promise<string[] | null> {
  const query = new URLSearchParams({ method: "source", project, dir, run, component: "image_forensics" });
  const response = await fetch(`/api/workbench?${query}`);
  const source = await response.json().catch(() => ({}));
  if (!response.ok || source.error) throw new Error(source.error || response.statusText);
  const rel = source.article?.xml_relpath;
  if (!rel) return null;
  const xml = await fetch(mediaUrl(project, dir, rel));
  if (!xml.ok) throw new Error(`XML ${xml.status} ${xml.statusText}`);
  return xmlEmails(await xml.text());
}

async function pdfEmails(url: string): Promise<string[]> {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ url, withCredentials: false }).promise;
  try {
    const texts: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      // mailto: link annotations first: they are exact where the text layer
      // may have split or ligatured the printed address.
      for (const a of await page.getAnnotations())
        if (typeof a.url === "string" && /^mailto:/i.test(a.url))
          texts.push(decodeURIComponent(a.url.replace(/^mailto:/i, "").split("?")[0]));
      const content = await page.getTextContent();
      let text = "";
      for (const it of content.items)
        if ("str" in it) text += it.str + (it.hasEOL ? "\n" : "");
      texts.push(text);
      page.cleanup();
    }
    return extractEmails(texts);
  } finally {
    void pdf.destroy();
  }
}

/** PubPeer's notify-authors field takes one line of addresses. */
export function joinEmails(emails: readonly string[]): string {
  return emails.join(", ");
}

/** One paper to read: its folder (a label when there are several) and how
 *  to get its addresses. `read` resolves to null when the paper has neither
 *  a PDF nor an XML on disk. */
export type EmailSource = { dir: string; read: () => Promise<{ source: "PDF" | "XML"; emails: string[] } | null> };

/** Author e-mail addresses from a paper's PDF, or its XML when it has none:
 *  the paper review page's files, resolved under the review (no component). */
export function paperEmailSource(dir: string, pdfUrl: string | null, xmlUrl: string | null): EmailSource {
  return {
    dir,
    read: async () => {
      if (pdfUrl) return { source: "PDF", emails: await pdfEmails(pdfUrl) };
      if (!xmlUrl) return null;
      const xml = await fetch(xmlUrl);
      if (!xml.ok) throw new Error(`XML ${xml.status} ${xml.statusText}`);
      return { source: "XML", emails: xmlEmails(await xml.text()) };
    },
  };
}

/** Author e-mail addresses read from each paper's PDF (or its XML when it
 *  has none), for a PubPeer submission. One list per paper: a cross-paper
 *  item has two author sets. The paper is read as soon as the component
 *  mounts, once per item: the addresses are always wanted. */
export function AuthorEmails({ project, item }: { project: string; item: Item }) {
  const papers = [...new Map((item.papers.length ? item.papers : [item.paper])
    .filter(p => p?.dir).map(p => [p.dir, p])).values()];
  const runId = item.run_id;
  const sources: EmailSource[] = papers.map(p => ({
    dir: p.dir,
    read: async () => {
      if (isPdfReference(p.pdf)) return { source: "PDF", emails: await pdfEmails(mediaUrl(project, p.dir, p.pdf)) };
      const emails = await paperXmlEmails(project, runId, p.dir);
      return emails ? { source: "XML", emails } : null;
    },
  }));
  const readKey = `${project}\u0000${runId}\u0000${item.id}\u0000` + papers.map(p => `${p.dir}\u0000${p.pdf ?? ""}`).join("|");
  return <PaperAuthorEmails readKey={readKey} sources={sources} />;
}

/** The list itself: reads every source once per `readKey`, on mount. */
export function PaperAuthorEmails({ readKey, sources }: { readKey: string; sources: EmailSource[] }) {
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { setFound(null); setCopied(null); }, [readKey]);
  const papers = sources;

  // `sources` is rebuilt every render; `readKey` stands for it.
  const sourcesRef = useRef(sources);
  useEffect(() => { sourcesRef.current = sources; });
  const startedFor = useRef<string | null>(null);
  const run = useCallback(async (key: string) => {
    setBusy(true);
    const out: Found[] = [];
    for (const p of sourcesRef.current) {
      try {
        const r = await p.read();
        out.push(r ? { dir: p.dir, ...r } : { dir: p.dir, error: "no PDF or XML on disk" });
      } catch (e) { out.push({ dir: p.dir, error: String(e instanceof Error ? e.message : e) }); }
    }
    // A newer key started meanwhile: its read reports, not this one.
    if (startedFor.current !== key) return;
    setFound(out); setBusy(false);
  }, []);

  // Once per key.
  useEffect(() => {
    if (startedFor.current === readKey || !papers.length) return;
    startedFor.current = readKey;
    void run(readKey);
  }, [readKey, run, papers.length]);

  async function copy(dir: string, email: string) {
    await navigator.clipboard.writeText(email);
    setCopied(`${dir}\u0000${email}`);
  }

  return (
    <div style={{ margin: "8px 0" }}>
      <div style={{ fontWeight: 600 }}
           title="Author e-mail addresses read from the paper's PDF, or its XML when there is no PDF (for PubPeer's notify-authors field)">
        Author e-mails{busy && <span className="muted" style={{ fontWeight: 400 }}> — reading paper…</span>}
      </div>
      {!papers.length && <p className="muted" style={{ margin: 0 }}>No paper to read.</p>}
      {found?.map(f => (
        <div key={f.dir} style={{ marginTop: 6 }}>
          {papers.length > 1 && <div className="mono muted" style={{ fontSize: 11 }}>{f.dir}</div>}
          {"error" in f ? <p className="muted" style={{ margin: 0 }}>Could not read: {f.error}</p>
            : !f.emails.length ? <p className="muted" style={{ margin: 0 }}>{f.source === "PDF"
                ? "No e-mail address found in the PDF text (it may be an image, or list none)."
                : "No e-mail address found in the XML (it may list none)."}</p>
            : <>
                {f.emails.length > 1 && (
                  <button type="button" style={{ fontSize: 11, marginTop: 4 }}
                          title="Copy every address, comma-separated, for PubPeer's notify-authors field"
                          onClick={() => void copy(f.dir, joinEmails(f.emails))}>
                    {copied === `${f.dir}\u0000${joinEmails(f.emails)}` ? "copied all" : `copy all ${f.emails.length}`}
                  </button>
                )}
                <ul style={{ margin: "2px 0", paddingLeft: 16 }}>
                  {f.emails.map(e => (
                    <li key={e} style={{ marginBottom: 2 }}>
                      <span className="mono" style={{ userSelect: "all" }}>{e}</span>{" "}
                      <button type="button" onClick={() => void copy(f.dir, e)} style={{ fontSize: 11 }}>
                        {copied === `${f.dir}\u0000${e}` ? "copied" : "copy"}
                      </button>
                    </li>
                  ))}
                </ul>
              </>}
        </div>
      ))}
    </div>
  );
}
