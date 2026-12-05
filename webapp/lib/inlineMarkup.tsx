import { Fragment, type ReactNode } from "react";

/** Harvested paper titles sometimes carry inline publisher markup as literal
 *  text (`<i>Cynanchum thesioides</i>`, `CO<sub>2</sub>`). Render the few
 *  formatting tags as React elements, drop every other tag, and never inject
 *  HTML: the title comes from third-party metadata. */
const TAGS: Record<string, "i" | "b" | "sub" | "sup" | "span"> = {
  i: "i", em: "i", italic: "i",
  b: "b", strong: "b", bold: "b",
  sub: "sub", sup: "sup",
  sc: "span", "small-caps": "span",
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Plain text with all tags removed, for `title=` attributes and sorting. */
export function stripInlineMarkup(s: string | null | undefined): string {
  return decode(String(s ?? "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

export function renderInlineMarkup(s: string | null | undefined): ReactNode {
  const text = String(s ?? "");
  if (!/[<&]/.test(text)) return text;
  type Frame = { tag: string | null; kids: ReactNode[] };
  const stack: Frame[] = [{ tag: null, kids: [] }];
  let key = 0;
  const re = /<\s*(\/?)\s*([a-z][\w:-]*)[^>]*?(\/?)\s*>/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  const close = () => {
    const f = stack.pop()!;
    const El = TAGS[f.tag!];
    stack[stack.length - 1].kids.push(<El key={key++}>{f.kids}</El>);
  };
  while ((m = re.exec(text))) {
    if (m.index > last) stack[stack.length - 1].kids.push(decode(text.slice(last, m.index)));
    last = re.lastIndex;
    const [, slash, rawName, selfClose] = m;
    const name = rawName.toLowerCase();
    if (!TAGS[name] || selfClose) continue;
    if (!slash) { stack.push({ tag: name, kids: [] }); continue; }
    const at = stack.map((f) => f.tag).lastIndexOf(name);
    if (at <= 0) continue;
    while (stack.length > at) close();
  }
  if (last < text.length) stack[stack.length - 1].kids.push(decode(text.slice(last)));
  while (stack.length > 1) close();
  return <Fragment>{stack[0].kids}</Fragment>;
}
