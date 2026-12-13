/** Links that hand a drafted email to the reviewer's own mail program.
 *  Pure, so they are tested without a browser. Nothing is sent by the app. */

export interface Recipient { email: string; selected: boolean }

export const ticked = (rows: readonly Recipient[]): string[] =>
  rows.filter((r) => r.selected && r.email).map((r) => r.email);

/** A `mailto:` link. Addresses are joined with commas, unescaped (RFC 6068
 *  allows that and mail programs expect it); subject and body are encoded. */
export function mailtoUrl(to: readonly string[], cc: readonly string[], subject: string, body: string): string {
  const q = [
    cc.length ? `cc=${cc.map(encodeURIComponent).join(",")}` : "",
    subject ? `subject=${encodeURIComponent(subject)}` : "",
    body ? `body=${encodeURIComponent(body.replace(/\r?\n/g, "\r\n"))}` : "",
  ].filter(Boolean).join("&");
  return `mailto:${to.map(encodeURIComponent).join(",")}${q ? `?${q}` : ""}`;
}

/** Gmail's compose window, pre-filled. */
export function gmailUrl(to: readonly string[], cc: readonly string[], subject: string, body: string): string {
  const q = new URLSearchParams({ view: "cm", fs: "1", to: to.join(","), cc: cc.join(","), su: subject, body });
  return `https://mail.google.com/mail/?${q}`;
}

/** Mail programs and browsers cut long `mailto:` links; past this, the pane
 *  says to copy the body instead. */
export const MAILTO_SAFE_LENGTH = 1900;

/** PubPeer's search, which lands on the article's page for its DOI. */
export const pubpeerSearchUrl = (doi: string): string =>
  `https://pubpeer.com/search?q=${encodeURIComponent(doi)}`;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The email body as HTML, for pasting into Gmail or another mail program
 *  with its formatting: paragraphs; a block whose lines are all indented by
 *  four spaces as code; Markdown links and bare URLs as links; and the opening sentence in its
 *  formatted form (title linked to the DOI, journal in italics, volume in
 *  bold) wherever the body still says it word for word. */
export function emailHtml(body: string, citation?: { plain?: string; html?: string } | null,
                          footer?: { plain?: string[]; html?: string[] } | null): string {
  // The footer's lines, plain -> formatted (its links), wherever they stand.
  const foot = new Map((footer?.plain || []).map((l, i) => [l, footer?.html?.[i] ?? ""] as const).filter(([l, h]) => l && h));
  const paras = body.replace(/\r\n?/g, "\n").split(/\n{2,}/).filter((p) => p.trim());
  // A Markdown link "[text](url)" (the code paragraph's GitHub link) becomes a link on its text; a bare URL links itself.
  const linkify = (s: string) => s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s<>"()]+)\)|https?:\/\/[^\s<>"]+[^\s<>".,;:)]/g,
    (m, text?: string, url?: string) => (url ? `<a href="${url}">${text}</a>` : `<a href="${m}">${m}</a>`));
  return paras.map((p) => {
    const lines = p.split("\n");
    if (lines.every((l) => /^ {4}|^\t/.test(l) || !l.trim())) {
      const code = lines.map((l) => l.replace(/^ {4}|^\t/, "")).join("\n");
      return `<pre style="font-family:monospace;background:#f5f5f5;padding:6px 8px">${escapeHtml(code)}</pre>`;
    }
    if (citation?.plain && citation.html && p.trim() === citation.plain) return `<p>${citation.html}</p>`;
    return `<p>${lines.map((l) => foot.get(l) ?? linkify(escapeHtml(l))).join("<br>")}</p>`;
  }).join("\n");
}

/** The code paragraph of a PubPeer comment, linking the repository (Dan,
 *  2026-12-11; the toolkit's `drafts.pubpeer_repo_closing`), naming the model
 *  that wrote the repository when known (Dan, 2026-12-12). */
export const repoClosing = (repoUrl: string, model?: string | null): string =>
  `[Code to reproduce these findings can be found in this Github repository](${repoUrl}). `
  + "Note that the README.md in that repository, which contains more granular information, was written by "
  + (model ? `an AI model, ${model}.` : "an AI model.");

// The model named in a draft's own code paragraph ("written by an AI model, Claude Opus 5.5.").
const README_MODEL = /written by an AI model, (Claude [A-Za-z]+ [\d.]*\d(?: and Claude [A-Za-z]+ [\d.]*\d)*)\./;

/** How the findings were found: the paragraph before the code paragraph (the
 *  toolkit's `drafts.METHOD_NOTE`; Dan, 2026-12-11). */
export const METHOD_NOTE = "These findings were found using a "
  + "[code I developed](https://github.com/The-Metascience-Observatory/metascience-observatory-rng-detector) for finding "
  + "unreported random number generator usage in scientific papers and datasets. The initial findings from the code were "
  + "first reviewed by an AI model and then were reviewed by myself personally in detail.";
/** The note before "code I developed" was linked: an email sent then gets the link in its copy. */
const OLD_METHOD_NOTE = "These findings were found using a code I developed for finding";

// A paragraph about where the code is: the attached .zip, "available on
// request", or a link to the repository.
const CODE_PARAGRAPH = /^(I am attaching a \.zip\b|The code to reproduce these findings is available on request|\[On Github you can find code\b|\[Code to reproduce these findings\b)/i;
const LINKED = /\]\((https:\/\/github\.com\/[^)\s]+)\)/;

/** `md` (Markdown paragraphs) with its code paragraph in the PubPeer wording
 *  (`repoClosing`), linking `repoUrl`, the repository when it is public now:
 *  the .zip or "on request" sentence of a draft written while it was private
 *  becomes the link, the email's own link paragraph is reworded, and a comment
 *  with no code paragraph gains one at the end. Without `repoUrl` a paragraph
 *  that already links GitHub is reworded with its own link; anything else is
 *  left as it is. */
export function withRepoLink(md: string, repoUrl?: string | null): string {
  const paras = md.split(/\n\n/);
  const at = paras.findIndex((p) => CODE_PARAGRAPH.test(p.trim()));
  const url = repoUrl || (at >= 0 ? paras[at].match(LINKED)?.[1] : undefined);
  if (!url) return md;
  const model = at >= 0 ? paras[at].match(README_MODEL)?.[1] : undefined;   // keep the draft's own model
  if (at >= 0) paras[at] = repoClosing(url, model);
  else paras.push(repoClosing(url));
  return paras.join("\n\n");
}

/** `md` with `METHOD_NOTE` as its own paragraph right before the code
 *  paragraph, when it has one and the note is not there yet. RNG findings only:
 *  an image finding's draft also attaches code. */
export function withMethodNote(md: string): string {
  if (md.includes(METHOD_NOTE)) return md;
  if (md.includes(OLD_METHOD_NOTE)) {
    return md.replace(OLD_METHOD_NOTE, "These findings were found using a "
      + "[code I developed](https://github.com/The-Metascience-Observatory/metascience-observatory-rng-detector) for finding");
  }
  const paras = md.split(/\n\n/);
  const at = paras.findIndex((p) => CODE_PARAGRAPH.test(p.trim()));
  if (at < 0) return md;
  paras.splice(at, 0, METHOD_NOTE);
  return paras.join("\n\n");
}

/** The language of a code block, for its Markdown fence (the toolkit's
 *  `drafts._code_lang`): "r", "matlab", "python", "stata", else "". */
export function codeLang(code: string): string {
  if (/^\s*(import|from)\s+\w|\bnp\./m.test(code)) return "python";
  if (/<-|\bset\.seed\(|\brnorm\(|\brunif\(/.test(code)) return "r";
  if (/^\s*%|\brng\(|\brandn?\(\s*\d|;\s*(%|$)/m.test(code)) return "matlab";
  if (/\bimport\b|\bnp\.|^\s*#|\bdef\b/m.test(code)) return "python";
  if (/^\s*set seed\b|\brnormal\(|\bruniform\(/m.test(code)) return "stata";
  return "";
}

/** The email body as a PubPeer comment in Markdown (the toolkit's
 *  `drafts.pubpeer_from_email`, on the body as it stands in the editor):
 *  without the greeting, the opening citation (the comment sits on the
 *  article's page), the plan to post and the sign-off; indented code becomes
 *  a fenced block with its language. The repository paragraph is kept; a
 *  paragraph about an attached .zip becomes "available on request". */
const LANGUAGE_NAMES: Record<string, string> = { python: "Python", r: "R", matlab: "MATLAB", stata: "Stata" };

/** Adjacent ```fenced``` blocks with only blank lines between them become one
 *  block, unless their languages differ (Dan, 2026-12-11; the toolkit's
 *  `drafts.join_code_blocks`). */
export function joinCodeBlocks(md: string): string {
  type Seg = { fence: boolean; lang: string; lines: string[] };
  const segs: Seg[] = [];
  let open: Seg | null = null;
  for (const l of md.split("\n")) {
    const m = l.match(/^```(\w*)\s*$/);
    if (!open && m) open = { fence: true, lang: m[1], lines: [] };
    else if (open && /^```\s*$/.test(l)) { segs.push(open); open = null; }
    else if (open) open.lines.push(l);
    else if (segs.length && !segs[segs.length - 1].fence) segs[segs.length - 1].lines.push(l);
    else segs.push({ fence: false, lang: "", lines: [l] });
  }
  if (open) return md;
  const same = (a: string, b: string) => !a || !b || a === b;
  const out: Seg[] = [];
  for (const s of segs) {
    const gap = out[out.length - 1], prev = out[out.length - 2];
    if (s.fence && gap && !gap.fence && !gap.lines.join("").trim() && prev?.fence
        && same(prev.lang || codeLang(prev.lines.join("\n")), s.lang || codeLang(s.lines.join("\n")))) {
      out.pop(); prev.lang ||= s.lang; prev.lines.push(...s.lines);
    } else out.push(s);
  }
  return out.map((s) => (s.fence ? ["```" + s.lang, ...s.lines, "```"].join("\n") : s.lines.join("\n"))).join("\n");
}

/** Not mentioned (Dan, 2026-12-11): a Data Availability Statement offering the
 *  data on request (the toolkit's `drafts.drop_on_request_availability`). */
export function dropOnRequestAvailability(md: string): string {
  if (!/The Data Availability Statement says the data are available\b[^.\n]*\brequest\b/.test(md)) return md;
  return md.replace(/[ \t]*The Data Availability Statement says the data are available\b[^.\n]*\brequest\b[^.\n]*\./g, "")
    .replace(/\n[ \t]*\n([ \t]*\n)+/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

export function pubpeerMarkdown(body: string, citationPlain?: string | null): string {
  const out: string[] = [];
  for (const p of body.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const lines = p.split("\n");
    const t = p.trim();
    if (!t) continue;
    if (lines.length === 1 && /^\s*(dear|hi|hello)\b/i.test(lines[0])) continue;
    if ((citationPlain && t === citationPlain.trim()) || /^I am writing about\b/.test(t)) continue;
    if (/^I plan to post\b/i.test(t)) continue;
    if (/^\s*((best|kind|warm)\s+)?(regards|wishes)\b|^\s*(sincerely|thank you|thanks)[,.!]?\s*$/i.test(lines[0])) break;
    if (lines.every((l) => /^ {4}|^\t/.test(l) || !l.trim())) {
      const code = lines.map((l) => l.replace(/^ {4}|^\t/, "")).join("\n");
      out.push("```" + codeLang(code) + "\n" + code + "\n```");
      continue;
    }
    // Nothing is attached to a comment: the .zip sentence becomes an offer.
    // A comment asks the authors only (Dan, 2026-12-11; the toolkit's `drafts.ask_authors_only`).
    const para = /^I am attaching a \.zip\b/i.test(t) ? "The code to reproduce these findings is available on request."
      : dropOnRequestAvailability(t.replace(/^I ask the editors to assess this matter, and the (authors?) to\b/, "I ask the $1 to"));
    if (para.trim()) out.push(para);
  }
  // "The code to reproduce ..." right before a fenced block names its language
  // ("The R code to reproduce ..."), as the toolkit's `drafts.name_code_language`.
  for (let i = 0; i + 1 < out.length; i++) {
    const lang = LANGUAGE_NAMES[out[i + 1].match(/^```(\w+)\n/)?.[1] ?? ""];
    if (lang && /^The code to reproduce\b/.test(out[i])) out[i] = out[i].replace(/^The code\b/, `The ${lang} code`);
  }
  return joinCodeBlocks(out.join("\n\n"));
}

const GREETING = (p: string) => p.split("\n").length === 1 && /^\s*(dear|hi|hello)\b/i.test(p);
const CLOSING = (p: string) => /^I plan to post\b/i.test(p.trim())
  || /^\s*((best|kind|warm)\s+)?(regards|wishes)\b|^\s*(sincerely|thank you|thanks)[,.!]?\s*$/i.test(p.split("\n")[0]);

/** The email body with its findings rewritten from `md`, the PubPeer Markdown
 *  the reviewer edited (Dan, 2026-12-12: editing the Markdown changes the
 *  email too). The body's own greeting and opening citation, and its plan to
 *  post and sign-off, stay; between them stands `md` in the email's form:
 *  fenced code indented by four spaces, and the ask to the authors addressed
 *  to the editors as well. `pubpeerMarkdown` of the result gives `md` back. */
export function emailFromMarkdown(md: string, body: string, citationPlain?: string | null): string {
  const paras = body.replace(/\r\n?/g, "\n").split(/\n\s*\n/).filter((p) => p.trim());
  let start = 0;
  while (start < paras.length && (GREETING(paras[start]) || (citationPlain && paras[start].trim() === citationPlain.trim())
    || /^I am writing about\b/.test(paras[start].trim()))) start++;
  let end = start;
  while (end < paras.length && !CLOSING(paras[end])) end++;
  const middle: string[] = [];
  let code: string[] | null = null;
  for (const line of md.replace(/\r\n?/g, "\n").trim().split("\n")) {
    if (code) {
      if (/^```\s*$/.test(line)) { middle.push("\n" + code.map((l) => (l.trim() ? `    ${l}` : "")).join("\n") + "\n"); code = null; }
      else code.push(line);
    } else if (/^```\w*\s*$/.test(line)) code = [];
    else middle.push(line);
  }
  if (code) middle.push("```", ...code);
  const findings = middle.join("\n").replace(/\n{3,}/g, "\n\n").trim()
    .replace(/^I ask the (authors?) to\b/m, "I ask the editors to assess this matter, and the $1 to");
  return [...paras.slice(0, start), findings, ...paras.slice(end)].filter((p) => p.trim()).join("\n\n");
}

type DraftLike = {
  name: string; kind: string; body: string; sent?: unknown; addresses_only?: boolean;
  citation?: { plain?: string } | null;
  /** The PubPeer Markdown as the reviewer edited it in the email editor. */
  markdown?: string | null;
};

/** The PubPeer Markdown for a paper, from its drafts (newest first, as the
 *  drafts list gives them): the newest email marked sent, else the newest
 *  email with text, each through `pubpeerMarkdown`; else the newest PubPeer
 *  draft with text. With `repoUrl` (the repository, when it is public) the
 *  code paragraph links it (`withRepoLink`). `from` names the draft used; null
 *  when there is none. The review page's "Copy PubPeer Markdown" button. */
export function pubpeerMarkdownOf(drafts: readonly DraftLike[] | undefined | null, repoUrl?: string | null,
  rng = false): { text: string; from: string; sent: boolean; edited?: boolean } | null {
  const finish = (md: string) => {
    const linked = withRepoLink(joinCodeBlocks(dropOnRequestAvailability(md)), repoUrl);
    return rng ? withMethodNote(linked) : linked;
  };
  const emails = (drafts || []).filter((d) => d.kind === "email" && !d.addresses_only && d.body.trim());
  // Markdown the reviewer edited by hand is used as it is, ahead of any
  // Markdown made from an email body.
  const edited = emails.find((d) => d.markdown?.trim());
  if (edited) return { text: edited.markdown!.trim(), from: edited.name, sent: !!edited.sent, edited: true };
  const email = emails.find((d) => d.sent) ?? emails[0];
  if (email) {
    const text = pubpeerMarkdown(email.body, email.citation?.plain);
    if (text) return { text: finish(text), from: email.name, sent: !!email.sent };
  }
  const comment = (drafts || []).find((d) => d.kind === "pubpeer" && d.body.trim());
  return comment ? { text: finish(comment.body.trim()), from: comment.name, sent: !!comment.sent } : null;
}
