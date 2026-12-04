/** An email, as a saved `.eml` file or as pasted rich text, turned into the
 *  website write-up's blocks: Markdown text and images, in the email's order
 *  (Dan, 2026-12-04). Pure apart from the `DOMParser` the HTML step is given.
 *
 *  A `.eml` file carries every inline image as a MIME part, so nothing is lost.
 *  A paste carries only what the mail app put on the clipboard: Gmail's
 *  images are links that need the reader's Google login, and the page cannot
 *  download them; those come back as `missing` segments for the reviewer to
 *  paste one by one. */

export type EmailPart = { contentType: string; cid: string; filename: string; inline: boolean; bytes: Uint8Array };
export type ParsedEmail = { subject: string; html: string; text: string; parts: EmailPart[] };

export type Segment =
  | { kind: "text"; markdown: string }
  | { kind: "image"; bytes: Uint8Array; contentType: string; name?: string }
  /** An image the email showed that could not be read (an outside link).
   *  `name` is its file name as the email gave it (Gmail's alt text), if any:
   *  a `.gif` there that arrives as a still picture is reported. */
  | { kind: "missing"; src: string; name?: string };

/** The file name an `<img>` names: its alt text when that looks like a file
 *  name (Gmail writes the attachment's), else the last part of its src. */
export function imageName(alt: string, src: string): string {
  if (/\.[a-z0-9]{2,5}$/i.test(alt.trim())) return alt.trim();
  const tail = src.split(/[?#]/)[0].split("/").pop() || "";
  return /\.[a-z0-9]{2,5}$/i.test(tail) ? decodeURIComponent(tail) : "";
}

/** True when the bytes start like a GIF. */
export const isGifBytes = (b: Uint8Array) => b.length >= 6 && String.fromCharCode(...b.subarray(0, 6)).startsWith("GIF8");

// ------------------------------------------------------------------ MIME

const latin1 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return s; };
const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function decodeCharset(bytes: Uint8Array, charset: string): string {
  try { return new TextDecoder(charset || "utf-8").decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

function base64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, "");
  return bytesOf(atob(clean.slice(0, clean.length - (clean.length % 4))));
}

function quotedPrintable(s: string): Uint8Array {
  const t = s.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "=" && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}

/** RFC 2047 encoded words in a header (`=?utf-8?B?...?=`). */
export function decodeHeader(v: string): string {
  return v.replace(/\?=\s+=\?/g, "?==?").replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, cs: string, enc: string, text: string) =>
    decodeCharset(enc.toUpperCase() === "B" ? base64(text) : quotedPrintable(text.replace(/_/g, " ")), cs));
}

type Headers = Map<string, string>;

function splitHead(raw: string): { headers: Headers; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  const head = m ? raw.slice(0, m.index) : raw;
  const body = m ? raw.slice(m.index + m[0].length) : "";
  const headers: Headers = new Map();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) { const k = line.slice(0, i).trim().toLowerCase(); if (!headers.has(k)) headers.set(k, line.slice(i + 1).trim()); }
  }
  return { headers, body };
}

/** `text/html; charset="utf-8"` -> its value and parameters. */
function params(v: string): { value: string; p: Record<string, string> } {
  const [value, ...rest] = v.split(";");
  const p: Record<string, string> = {};
  for (const r of rest) {
    const i = r.indexOf("=");
    if (i > 0) p[r.slice(0, i).trim().toLowerCase().replace(/\*$/, "")] = r.slice(i + 1).trim().replace(/^"|"$/g, "");
  }
  return { value: value.trim().toLowerCase(), p };
}

function walk(raw: string, out: ParsedEmail, depth = 0): void {
  if (depth > 12) return;
  const { headers, body } = splitHead(raw);
  const ct = params(headers.get("content-type") || "text/plain");
  if (ct.value.startsWith("multipart/") && ct.p.boundary) {
    const b = "--" + ct.p.boundary;
    const pieces = body.split(b);
    // pieces[0] is the preamble; a piece starting "--" is the epilogue.
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith("--")) break;
      walk(piece.replace(/^\r?\n/, ""), out, depth + 1);
    }
    return;
  }
  if (ct.value === "message/rfc822") { walk(body, out, depth + 1); return; }
  const enc = (headers.get("content-transfer-encoding") || "").toLowerCase();
  const bytes = enc === "base64" ? base64(body) : enc === "quoted-printable" ? quotedPrintable(body) : bytesOf(body);
  const disp = params(headers.get("content-disposition") || "");
  const filename = decodeHeader(disp.p.filename || ct.p.name || "");
  if ((ct.value === "text/html" || ct.value === "text/plain") && disp.value !== "attachment") {
    const text = decodeCharset(bytes, ct.p.charset || "utf-8");
    if (ct.value === "text/html" && !out.html) out.html = text;
    else if (ct.value === "text/plain" && !out.text) out.text = text;
    return;
  }
  out.parts.push({
    contentType: ct.value, filename, inline: disp.value !== "attachment",
    cid: (headers.get("content-id") || "").replace(/^<|>$/g, "").trim(), bytes,
  });
}

/** A saved email (`.eml`, RFC 822 / MIME). */
export function parseEml(file: Uint8Array | string): ParsedEmail {
  const raw = typeof file === "string" ? file : latin1(file);
  const out: ParsedEmail = { subject: "", html: "", text: "", parts: [] };
  out.subject = decodeHeader(splitHead(raw).headers.get("subject") || "");
  walk(raw, out);
  return out;
}

// --------------------------------------------------------- HTML -> blocks

const SKIP = new Set(["SCRIPT", "STYLE", "HEAD", "TITLE", "META", "NOSCRIPT", "TEMPLATE"]);
const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "TABLE", "TR", "UL", "OL", "LI", "BLOCKQUOTE", "PRE",
  "H1", "H2", "H3", "H4", "H5", "H6", "HR"]);

/** The earlier messages a reply quotes, dropped: Gmail's `gmail_quote`, Apple
 *  Mail's quoted blockquote, Outlook's reply header and what follows it. */
function isQuoted(el: Element): boolean {
  const cls = el.getAttribute("class") || "";
  return /\bgmail_quote\b|\bgmail_extra\b|\byahoo_quoted\b/.test(cls)
    || (el.tagName === "BLOCKQUOTE" && el.getAttribute("type") === "cite")
    || el.id === "divRplyFwdMsg" || el.id === "appendonsend";
}

/** The email's HTML as text and image segments, in order. `image(src)` turns
 *  an `<img src>` into its bytes (a `cid:` part, a `data:` URI), or null. */
export function htmlToSegments(html: string, parser: DOMParser,
                               image: (src: string) => { bytes: Uint8Array; contentType: string } | null): Segment[] {
  const doc = parser.parseFromString(html, "text/html");
  const segs: Segment[] = [];
  let buf = "";
  const flush = () => {
    const md = buf.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (md) segs.push({ kind: "text", markdown: md });
    buf = "";
  };
  const para = () => { if (buf && !buf.endsWith("\n\n")) buf += buf.endsWith("\n") ? "\n" : "\n\n"; };
  const inline = (n: Node, listDepth: number): void => {
    if (n.nodeType === 3) { buf += (n.textContent || "").replace(/\s+/g, " "); return; }
    if (n.nodeType !== 1) return;
    const el = n as Element, tag = el.tagName;
    if (SKIP.has(tag) || isQuoted(el)) return;
    if (tag === "IMG") {
      const src = el.getAttribute("src") || "";
      const w = Number(el.getAttribute("width")), h = Number(el.getAttribute("height"));
      if ((w && w <= 2) || (h && h <= 2)) return; // tracking pixels
      flush();
      const got = src ? image(src) : null;
      const name = imageName(el.getAttribute("alt") || "", src);
      segs.push(got ? { kind: "image", ...got, ...(name ? { name } : {}) } : { kind: "missing", src, ...(name ? { name } : {}) });
      return;
    }
    if (tag === "BR") { buf += "\n"; return; }
    if (tag === "HR") { para(); buf += "---"; para(); return; }
    const kids = () => el.childNodes.forEach((c) => inline(c, tag === "UL" || tag === "OL" ? listDepth + 1 : listDepth));
    // Text wrapped round an image (a linked logo, a bold figure) is left plain:
    // the image flushed the text before it.
    if (el.querySelector("img")) { if (BLOCK.has(tag)) para(); kids(); if (BLOCK.has(tag)) para(); return; }
    const wrap = (mark: string) => {
      const before = buf.length; kids();
      const inner = buf.slice(before);
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
      buf = buf.slice(0, before) + (m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner);
    };
    if (tag === "B" || tag === "STRONG") return wrap("**");
    if (tag === "I" || tag === "EM") return wrap("*");
    if (tag === "A") {
      const href = el.getAttribute("href") || "";
      const before = buf.length; kids();
      const text = buf.slice(before).trim();
      if (/^https?:\/\//i.test(href) && text) {
        buf = buf.slice(0, before) + (text === href ? href : `[${text}](${href})`);
      }
      return;
    }
    if (/^H[1-6]$/.test(tag)) { para(); buf += "#".repeat(Math.min(3, Number(tag[1]))) + " "; kids(); para(); return; }
    if (tag === "LI") {
      if (!buf.endsWith("\n") && buf) buf += "\n";
      const ordered = el.parentElement?.tagName === "OL";
      buf += "  ".repeat(Math.max(0, listDepth - 1)) + (ordered ? `${[...el.parentElement!.children].indexOf(el) + 1}. ` : "- ");
      kids(); buf += "\n"; return;
    }
    if (tag === "TD" || tag === "TH") { kids(); buf += " "; return; }
    if (BLOCK.has(tag)) { para(); kids(); para(); return; }
    kids();
  };
  inline(doc.body, 0);
  flush();
  return segs;
}

/** `data:image/png;base64,...` -> its bytes. */
export function dataUri(src: string): { bytes: Uint8Array; contentType: string } | null {
  const m = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(src);
  if (!m || !m[1].startsWith("image/")) return null;
  return { contentType: m[1], bytes: m[2] ? base64(m[3]) : bytesOf(decodeURIComponent(m[3])) };
}

/** A parsed `.eml` as segments: its HTML (or plain text), each inline image in
 *  place, then any image attached but not shown in the body. */
export function emlToSegments(email: ParsedEmail, parser: DOMParser): Segment[] {
  const used = new Set<EmailPart>();
  const byCid = new Map(email.parts.filter((p) => p.cid).map((p) => [p.cid.toLowerCase(), p]));
  const byName = new Map(email.parts.filter((p) => p.filename).map((p) => [p.filename.toLowerCase(), p]));
  const segs = email.html
    ? htmlToSegments(email.html, parser, (src) => {
      if (src.startsWith("data:")) return dataUri(src);
      const key = decodeURIComponent(src.replace(/^cid:/i, "")).toLowerCase();
      const part = src.toLowerCase().startsWith("cid:") ? byCid.get(key) : byName.get(key);
      if (!part || !part.contentType.startsWith("image/")) return null;
      used.add(part);
      return { bytes: part.bytes, contentType: part.contentType };
    })
    : email.text.trim() ? [{ kind: "text" as const, markdown: email.text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() }] : [];
  for (const p of email.parts) {
    if (!used.has(p) && p.contentType.startsWith("image/")) segs.push({ kind: "image", bytes: p.bytes, contentType: p.contentType });
  }
  return segs;
}
