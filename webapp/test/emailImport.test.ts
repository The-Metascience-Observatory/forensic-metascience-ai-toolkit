// @vitest-environment jsdom
// An email (.eml or pasted HTML) as the website write-up's blocks (Dan, 2026-12-04).
import assert from "node:assert/strict";
import { test } from "vitest";

import { dataUri, emlToSegments, htmlToSegments, imageName, isGifBytes, parseEml } from "../lib/emailImport";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const EML = [
  "From: A <a@x.org>",
  "Subject: =?UTF-8?B?RmlndXJlIDMg4oCUIGR1cGxpY2F0aW9u?=",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="outer"',
  "",
  "--outer",
  'Content-Type: multipart/related; boundary="rel"',
  "",
  "--rel",
  "Content-Type: text/html; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "<p>Dear editor,</p><p>Panels <b>3B</b> and 3D match =E2=80=94 see <a href=3D\"https://doi.org/10.1/x\">=",
  "the paper</a>.</p><img src=3D\"cid:fig1@x\" width=3D\"400\"><p>Second para.</p>",
  "<img src=3D\"https://mail.google.com/x\"><img src=3D\"https://t.co/p\" width=3D\"1\" height=3D\"1\">",
  "<div class=3D\"gmail_quote\">On Monday someone wrote: old text</div>",
  "--rel",
  "Content-Type: image/png",
  "Content-Transfer-Encoding: base64",
  "Content-ID: <fig1@x>",
  "",
  PNG,
  "--rel--",
  "--outer",
  "Content-Type: image/png; name=\"extra.png\"",
  "Content-Disposition: attachment; filename=\"extra.png\"",
  "Content-Transfer-Encoding: base64",
  "",
  PNG,
  "--outer--",
  "",
].join("\r\n");

test("parseEml reads the subject, the HTML and the image parts", () => {
  const e = parseEml(new TextEncoder().encode(EML));
  assert.equal(e.subject, "Figure 3 — duplication");
  assert.match(e.html, /Panels <b>3B<\/b> and 3D match — see <a href="https:\/\/doi.org\/10.1\/x">the paper<\/a>/);
  assert.deepEqual(e.parts.map((p) => [p.contentType, p.cid, p.inline]), [["image/png", "fig1@x", true], ["image/png", "", false]]);
  assert.equal(e.parts[0].bytes[1], 0x50); // "\x89PNG"
});

test("emlToSegments keeps the email's order, drops quoted replies and tracking pixels", () => {
  const segs = emlToSegments(parseEml(EML), new DOMParser());
  assert.deepEqual(segs.map((s) => s.kind), ["text", "image", "text", "missing", "image"]);
  assert.equal(segs[0].kind === "text" && segs[0].markdown,
    "Dear editor,\n\nPanels **3B** and 3D match — see [the paper](https://doi.org/10.1/x).");
  assert.equal(segs[2].kind === "text" && segs[2].markdown, "Second para.");
  assert.equal(segs[3].kind === "missing" && segs[3].src, "https://mail.google.com/x");
  assert.ok(!JSON.stringify(segs).includes("old text"));
});

test("pasted HTML: lists, line breaks and data: images", () => {
  const html = `<div>Hi<br>there</div><ul><li>one</li><li>two</li></ul><img src="data:image/png;base64,${PNG}">`;
  const segs = htmlToSegments(html, new DOMParser(), dataUri);
  assert.deepEqual(segs.map((s) => s.kind), ["text", "image"]);
  assert.equal(segs[0].kind === "text" && segs[0].markdown, "Hi\nthere\n\n- one\n- two");
});

test("a plain-text email is one text block", () => {
  const segs = emlToSegments(parseEml("Subject: x\r\nContent-Type: text/plain\r\n\r\nLine 1\r\n\r\n\r\n\r\nLine 2\r\n"), new DOMParser());
  assert.deepEqual(segs, [{ kind: "text", markdown: "Line 1\n\nLine 2" }]);
});

test("a Gmail image keeps its file name (alt text), so a GIF pasted as a still picture can be named", () => {
  const html = `<p>close-up:</p><img src="https://mail.google.com/mail/u/0?ui=2&attid=0.1&disp=emb" alt="d9cab376.gif" width="300"><img src="data:image/png;base64,${PNG}" alt="still.png">`;
  const segs = htmlToSegments(html, new DOMParser(), dataUri);
  assert.deepEqual(segs.map((s) => s.kind === "text" ? "text" : `${s.kind}:${s.name}`), ["text", "missing:d9cab376.gif", "image:still.png"]);
  assert.equal(imageName("", "https://x.org/a/fig%201.gif?x=1"), "fig 1.gif");
  assert.equal(imageName("Figure 2", "cid:abc"), "");
  assert.ok(isGifBytes(new TextEncoder().encode("GIF89a...")) && !isGifBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0])));
});
