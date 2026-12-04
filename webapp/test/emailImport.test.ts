// @vitest-environment jsdom
// An email (.eml or pasted HTML) as the website write-up's blocks (Dan, 2026-12-04).
import assert from "node:assert/strict";
import { test } from "vitest";

import { dataUri, emlToSegments, htmlToSegments, parseEml } from "../lib/emailImport";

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
