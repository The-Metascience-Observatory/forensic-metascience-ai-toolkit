import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { METHOD_NOTE, afterAll, expect, test } from "vitest";

import { latestPubpeerComment } from "../lib/websiteFinding.ts";
import { METHOD_NOTE, dropOnRequestAvailability, emailFromMarkdown, emailHtml, joinCodeBlocks, withMethodNote, gmailUrl, mailtoUrl, pubpeerMarkdown, pubpeerMarkdownOf, pubpeerSearchUrl, repoClosing, ticked, withRepoLink } from "../lib/draftLinks.ts";
import {
  jobArgv, jobFile, listDrafts, paperXmlAddresses, readJob, recordSent, saveDraft, startJob,
} from "../lib/paperDrafts.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "paper-drafts-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const paper = (name = "10.1--x") => {
  const p = fs.mkdtempSync(path.join(tmp, "p-"));
  const dir = path.join(p, name);
  fs.mkdirSync(path.join(dir, "drafts"), { recursive: true });
  return dir;
};
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const OPTS = {
  kind: "email", authors: ["a@uni.edu", "not an address", "b@x.org,c@y.org"], who: "Dan\nElton",
  repoUrl: "https://github.com/Org/Repo-1", repoVisibility: "PRIVATE", contactsDir: "/srv/proj",
  exclude: ["f_1", "bad id;rm"],
};

test("the job argv keeps only well-formed addresses, ids and a GitHub URL", () => {
  const argv = jobArgv("/srv/proj/10.1--x", OPTS);
  const opt = (k) => argv[argv.indexOf(k) + 1];
  assert.deepEqual(argv.slice(0, 3), ["-m", "forensic_metascience_ai_toolkit.drafts", "/srv/proj/10.1--x"]);
  assert.equal(opt("--authors"), "a@uni.edu", "a comma would split one entry into two addresses");
  assert.equal(opt("--who"), "Dan Elton");
  assert.equal(opt("--exclude"), "f_1");
  assert.equal(opt("--repo-url"), "https://github.com/Org/Repo-1");
  assert.equal(jobArgv("/p", { ...OPTS, repoUrl: "https://evil.example/x" }).includes("https://evil.example/x"), false);
});

test("the job argv names the backend the user picked (drafts.py defaults to the CLI)", () => {
  const backend = (b) => { const a = jobArgv("/p", { ...OPTS, backend: b }); return a.includes("--backend") ? a[a.indexOf("--backend") + 1] : null; };
  assert.equal(backend("api"), "api");
  assert.equal(backend("cli"), "cli");
  assert.equal(backend("auto"), "auto", "API then CLI only when picked; drafts.py's default is the CLI");
  assert.equal(backend(undefined), null);
  assert.equal(backend("--dangerously-skip-permissions"), null);
});

test("the job argv names the model only when it is Opus or Sonnet", () => {
  const model = (m) => { const a = jobArgv("/p", { ...OPTS, model: m }); return a.includes("--model") ? a[a.indexOf("--model") + 1] : null; };
  assert.equal(model("sonnet"), "sonnet");
  assert.equal(model("opus"), "opus");
  assert.equal(model(undefined), null, "drafts.py's default applies");
  assert.equal(model("--dangerously-skip-permissions"), null);
});

test("starting a job writes 'starting' first, launches it, and refuses a second", async () => {
  const dir = paper();
  const launched = [];
  const job = await startJob(dir, OPTS, (argv, log) => { launched.push({ argv, log }); return 4242; });
  assert.equal(job.state, "starting");
  assert.deepEqual(job.steps.map((s) => s.name), ["authors", "contacts", "draft"]);
  assert.equal(launched.length, 1);
  assert.equal(launched[0].log, path.join(dir, "drafts", "job-email.log"));
  assert.equal((await readJob(dir, "email")).state, "starting");
  await assert.rejects(startJob(dir, OPTS, () => 1), /already being drafted/);
  // The other kind is independent.
  const pp = await startJob(dir, { ...OPTS, kind: "pubpeer" }, () => 1);
  assert.deepEqual(pp.steps.map((s) => s.name), ["authors", "draft"]);
});

test("a job that cannot launch is recorded as failed", async () => {
  const dir = paper();
  const job = await startJob(dir, OPTS, () => { throw new Error("ENOENT python"); });
  assert.equal(job.state, "error");
  assert.match((await readJob(dir, "email")).error, /could not start: ENOENT python/);
});

test("a running job whose process is gone, or one that never started, reads as failed", async () => {
  const dir = paper();
  writeJson(jobFile(dir, "email"), { state: "running", pid: 99, steps: [] });
  assert.equal((await readJob(dir, "email", Date.now(), () => true)).state, "running");
  const dead = await readJob(dir, "email", Date.now(), () => false);
  assert.equal(dead.state, "error");
  assert.match(dead.error, /stopped before it finished/);
  writeJson(jobFile(dir, "email"), { state: "starting", started_at: new Date(Date.now() - 120_000).toISOString(), steps: [] });
  assert.match((await readJob(dir, "email")).error, /did not start/);
  assert.equal(await readJob(paper(), "pubpeer"), null);
});

const DRAFT = {
  kind: "email", created_at: "2026-11-17T10:00:00Z", who: "Dan", model: "opus", paper: { doi: "10.1/x" },
  to: [{ name: "Ed", role: "editorial office", email: "ed@j.org", source_url: "https://j.org", verified: true, check: "", selected: true },
       { name: "Guess", role: "other", email: "g@j.org", source_url: "", verified: false, check: "", selected: false }],
  cc: [{ email: "a@uni.edu", selected: true, corresponding: true }],
  subject: "S", body: "B", repo_url: "", repo_visibility: "", contacts_note: "", sent: null,
};

test("drafts are listed newest first; stray files are ignored", async () => {
  const dir = paper();
  writeJson(path.join(dir, "drafts", "email-20261117-100000.json"), DRAFT);
  writeJson(path.join(dir, "drafts", "pubpeer-20261117-110000.json"), { ...DRAFT, kind: "pubpeer" });
  fs.writeFileSync(path.join(dir, "drafts", "letter-20250101-000000.md"), "old");
  writeJson(path.join(dir, "drafts", "job-email.json"), { state: "done" });
  const all = await listDrafts(dir);
  assert.deepEqual(all.map((d) => d.name), ["pubpeer-20261117-110000.json", "email-20261117-100000.json"]);
});

test("saving edits ticks, adds an address, and marks the draft sent", async () => {
  const dir = paper();
  const name = "email-20261117-100000.json";
  writeJson(path.join(dir, "drafts", name), DRAFT);
  const d = await saveDraft(dir, name, {
    to: [{ email: "ed@j.org", selected: false }, { email: "g@j.org", selected: true }],
    cc: [{ email: "a@uni.edu", selected: true }, { email: "New@Uni.edu", selected: true }],
    subject: "S2", body: "B2", sent: true,
  }, "Remy");
  assert.deepEqual(d.to.map((c) => c.selected), [false, true]);
  assert.deepEqual(d.cc.map((c) => c.email), ["a@uni.edu", "new@uni.edu"]);
  assert.equal(d.subject, "S2");
  assert.equal(d.sent.by, "Remy");
  assert.equal(d.edited.by, "Remy");
  const stored = JSON.parse(fs.readFileSync(path.join(dir, "drafts", name), "utf8"));
  assert.equal(stored.body, "B2");
  assert.equal("name" in stored, false);
  assert.equal(stored.to[0].verified, true, "fields the reviewer does not edit stay");
  assert.equal((await saveDraft(dir, name, { sent: false }, "Remy")).sent, null);
  assert.equal((await saveDraft(dir, name, { markdown: "## Edited" }, "Remy")).markdown, "## Edited");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "drafts", name), "utf8")).markdown, "## Edited");
  assert.equal("markdown" in (await saveDraft(dir, name, { markdown: null }, "Remy")), false, "null drops the edited Markdown");
  await assert.rejects(saveDraft(dir, name, { cc: [{ email: "nope", selected: true }] }, "R"), /Not an email address/);
  await assert.rejects(saveDraft(dir, "../../etc/passwd", {}, "R"), /No such draft/);
  await assert.rejects(saveDraft(dir, "email-20991231-000000.json", {}, "R"), /No such draft/);
});

test("author addresses are read from the paper's own XML", async () => {
  const dir = paper("10.2--y");
  fs.writeFileSync(path.join(dir, "10.2--y.xml"), "<article><email>yan@uni.edu</email><email>Zhu@Uni.edu</email></article>");
  assert.deepEqual(await paperXmlAddresses(dir), ["yan@uni.edu", "zhu@uni.edu"]);
  assert.deepEqual(await paperXmlAddresses(paper()), []);
});

test("mail links carry the ticked recipients, subject and body", () => {
  const to = ticked([{ email: "ed@j.org", selected: true }, { email: "g@j.org", selected: false }]);
  assert.deepEqual(to, ["ed@j.org"]);
  const m = mailtoUrl(to, ["a@uni.edu", "b@uni.edu"], "Figure 5 & data", "Line 1\nLine 2");
  assert.equal(m, "mailto:ed%40j.org?cc=a%40uni.edu,b%40uni.edu&subject=Figure%205%20%26%20data&body=Line%201%0D%0ALine%202");
  const g = new URL(gmailUrl(to, ["a@uni.edu"], "S", "B"));
  assert.equal(g.searchParams.get("to"), "ed@j.org");
  assert.equal(g.searchParams.get("cc"), "a@uni.edu");
  assert.equal(g.searchParams.get("su"), "S");
  assert.equal(pubpeerSearchUrl("10.1002/acn3.51800"), "https://pubpeer.com/search?q=10.1002%2Facn3.51800");
});

test("the formatted email: citation, code block, links, and escaping", () => {
  const citation = { plain: 'I am writing about "T", J 13, 1 (2022), doi:10.1/x.',
                     html: 'I am writing about "<a href="https://doi.org/10.1/x">T</a>", <i>J</i> <b>13</b>, 1 (2022), doi:10.1/x.' };
  const body = `Dear Editors,\n\n${citation.plain}\n\nThe values match:\n\n    set.seed(1); z <- rnorm(270)\n    23.26 + 5.38 * z[121:150]\n\nCode: https://github.com/O/R.\nA <b> & c\n\nBest,\nDan`;
  const html = emailHtml(body, citation);
  assert.match(html, /<p><a|<p>I am writing about "<a href="https:\/\/doi.org\/10.1\/x">T<\/a>", <i>J<\/i> <b>13<\/b>/);
  assert.match(html, /<pre[^>]*>set.seed\(1\); z &lt;- rnorm\(270\)\n23.26 \+ 5.38 \* z\[121:150\]<\/pre>/);
  assert.match(html, /<a href="https:\/\/github.com\/O\/R">https:\/\/github.com\/O\/R<\/a>\.<br>A &lt;b&gt; &amp; c/);
  assert.match(html, /<p>Best,<br>Dan<\/p>$/);
  // The code paragraph's Markdown link links its text, not the bare URL.
  assert.match(emailHtml("[On Github you can find code to reproduce these findings.](https://github.com/O/R-x) Please look."),
    /^<p><a href="https:\/\/github.com\/O\/R-x">On Github you can find code to reproduce these findings.<\/a> Please look.<\/p>$/);
  // An edited opening sentence stays as typed (plain).
  assert.doesNotMatch(emailHtml(body.replace("13, 1", "13, 2"), citation), /<i>J<\/i>/);
});

test("recordSent passes the draft to the publisher's draft_sent and keeps its outcome on the draft", async () => {
  const d = { name: "email-1.json", kind: "email", sent: { at: "2026-11-17T12:00:00Z", by: "Dan" } };
  const seen = [];
  const out = await recordSent("/p/10.1--x", d, true, "Dan\nElton", async (args) => { seen.push(args); return { events: ["journal_emailed"] }; });
  assert.deepEqual(seen[0], ["/p/10.1--x", "email-1.json", "--sent", "--who", "Dan Elton"]);
  assert.deepEqual(out.sent.db, { events: ["journal_emailed"] });
  const failed = await recordSent("/p", d, true, "Dan", async () => { throw new Error("python exited 1"); });
  assert.match(failed.sent.db.error, /not updated: python exited 1/);
  const undone = await recordSent("/p", { ...d, sent: null }, false, "Dan", async (args) => { seen.push(args); return {}; });
  assert.equal(seen[1][2], "--unsent");
  assert.equal(undone.sent, null);
});

test("an image finding is written beside the job and named in its argv", async () => {
  const { imageFinding, imageFile } = await import("../lib/paperDrafts.ts");
  const { imageDraftFinding } = await import("../lib/imageDraft.ts");
  const item = {
    id: "i:ab:1", run_id: "r1", kind: "within", detector_kind: "copy_move", sentence: "Fig. 2b and Fig. 4c share a region.",
    papers: [], paper: { dir: "10.1--x" }, region_coverage: { a: 0.4, b: 0.5 },
    panels: [
      { paper_dir: "10.1--x", figure_label: "Fig. 2", subfigure: { status: "ok", normalized: "b" }, placements: [{ page: 3 }, { page: 3 }], caption: "Control" },
      { paper_dir: "10.1--x", figure_label: "Fig. 4", placements: [{ page: 6 }], caption: null, caption_key: "k4" },
    ],
    captions: { k4: { caption: "Treated" } },
    adjudication: { verdict: "duplicate", explanation: "same cells" }, decision: { decision: "confirmed", note: "rotated" },
  };
  const f = imageDraftFinding(item, "rotated 90°");
  assert.deepEqual(f.panels.map((p) => [p.side, p.figure_label, p.subfigure, p.pages, p.caption]),
    [["A", "Fig. 2", "b", [3], "Control"], ["B", "Fig. 4", null, [6], "Treated"]]);
  assert.equal(f.how_they_match, "rotated 90°");
  assert.equal(f.reviewer_decision, "confirmed");
  assert.equal(f.papers, undefined, "a within-paper item names no other paper");

  const dir = paper();
  const launched = [];
  await startJob(dir, { ...OPTS, image: imageFinding(f) }, (argv) => { launched.push(argv); return 1; });
  const argv = launched[0];
  assert.equal(argv[argv.indexOf("--image-finding") + 1], imageFile(dir, "email"));
  assert.equal(JSON.parse(fs.readFileSync(imageFile(dir, "email"), "utf8")).item_id, "i:ab:1");
  assert.equal(jobArgv(dir, OPTS).includes("--image-finding"), false, "the paper page passes none");
  assert.equal(imageFinding([1, 2]), undefined);
  assert.throws(() => imageFinding({ x: "y".repeat(50_000) }), /too large/);
});

test("the website write-up starts from the newest PubPeer comment with text", () => {
  const drafts = [{ kind: "pubpeer", name: "pubpeer-2", body: "  " }, { kind: "email", name: "email-2", body: "E" },
                  { kind: "pubpeer", name: "pubpeer-1", body: "In Fig. 2 ...\n" }];
  assert.deepEqual(latestPubpeerComment(drafts), { name: "pubpeer-1", body: "In Fig. 2 ..." });
  assert.equal(latestPubpeerComment([]), null);
  assert.equal(latestPubpeerComment(undefined), null);
});

test("pubpeerMarkdown: the email as a PubPeer comment, code fenced with its language", () => {
  const cite = 'I am writing about "A paper", Journal 1, 2 (2020), doi:10.1/x.';
  const body = [
    "Dear Dr. Smith and author Jane Roe,", cite,
    "In S1 Data, 40 cells match numbers generated by MATLAB's randn after rng(0).",
    "The code to reproduce the columns looks like this:",
    "    rng(0);            % seed\n    z = randn(40, 1);  % column A",
    "I ask the editors to assess this matter.",
    "[On Github you can find code to reproduce these findings.](https://github.com/o/r) Please look at the README.md.",
    "I plan to post about this on Pubpeer and on my website shortly.",
    "Best regards,\n-- Dan\nFounder and Director, The Metascience Observatory",
  ].join("\n\n");
  expect(pubpeerMarkdown(body, cite)).toBe([
    "In S1 Data, 40 cells match numbers generated by MATLAB's randn after rng(0).",
    "The MATLAB code to reproduce the columns looks like this:",
    "```matlab\nrng(0);            % seed\nz = randn(40, 1);  % column A\n```",
    "I ask the editors to assess this matter.",
    "[On Github you can find code to reproduce these findings.](https://github.com/o/r) Please look at the README.md.",
  ].join("\n\n"));
  expect(pubpeerMarkdown("    set.seed(1)\n    x <- rnorm(5)")).toBe("```r\nset.seed(1)\nx <- rnorm(5)\n```");
  expect(pubpeerMarkdown("The code to reproduce the columns looks like this:\n\n    set.seed(1)\n    x <- rnorm(5)"))
    .toBe("The R code to reproduce the columns looks like this:\n\n```r\nset.seed(1)\nx <- rnorm(5)\n```");
  expect(pubpeerMarkdown("I am attaching a .zip file with code to reproduce these findings. Please look at the README.md."))
    .toBe("The code to reproduce these findings is available on request.");
  expect(pubpeerMarkdown("    import numpy as np\n    np.random.seed(42)")).toMatch(/^```python\n/);
  expect(pubpeerMarkdown("    import numpy as np\n    np.random.seed(5489)  # same as MATLAB rng('default');")).toMatch(/^```python\n/);
});

test("pubpeerMarkdownOf: the sent email, else the newest email, else the newest PubPeer draft", () => {
  const email = (name, body, sent = null) => ({ name, kind: "email", body, sent, citation: { plain: "I am writing about X." } });
  const comment = (name, body) => ({ name, kind: "pubpeer", body, sent: null });
  const body = (t) => `Dear Ed,\n\nI am writing about X.\n\n${t}\n\nBest regards,\n-- Dan`;
  expect(pubpeerMarkdownOf([email("email-3", body("New.")), email("email-2", body("Sent one."), { at: "x", by: "Dan" }),
                            comment("pubpeer-1", "Old comment.")]))
    .toEqual({ text: "Sent one.", from: "email-2", sent: true });
  expect(pubpeerMarkdownOf([comment("pubpeer-2", "C."), email("email-3", body("New.")), email("email-1", body("Old."))]))
    .toEqual({ text: "New.", from: "email-3", sent: false });
  expect(pubpeerMarkdownOf([{ ...email("email-4", body("Addr.")), addresses_only: true }, comment("pubpeer-2", " C. ")]))
    .toEqual({ text: "C.", from: "pubpeer-2", sent: false });
  expect(pubpeerMarkdownOf([])).toBeNull();
  expect(pubpeerMarkdownOf([email("email-3", body("New.")), { ...email("email-2", body("Sent one."), { at: "x", by: "Dan" }), markdown: "## Hand edited\n" }],
                           "https://github.com/O/R", true))
    .toEqual({ text: "## Hand edited", from: "email-2", sent: true, edited: true });
  expect(pubpeerMarkdownOf(undefined)).toBeNull();
});

test("withRepoLink: a public repository replaces the .zip or on-request sentence, or is added", () => {
  const url = "https://github.com/o/r";
  const zip = "I am attaching a .zip file with code to reproduce these findings. Please look at the README.md.";
  const M = `${METHOD_NOTE}\n\n`;
  expect(withRepoLink(`Finding.\n\n${zip}`, url)).toBe(`Finding.\n\n${repoClosing(url)}`);
  expect(withRepoLink("Finding.\n\nThe code to reproduce these findings is available on request.", url))
    .toBe(`Finding.\n\n${repoClosing(url)}`);
  expect(withRepoLink("Finding.\n\n[On Github you can find code to reproduce these findings.](https://github.com/o/old) X", url))
    .toBe(`Finding.\n\n${repoClosing(url)}`);
  expect(withRepoLink("Finding.", url)).toBe(`Finding.\n\n${repoClosing(url)}`);
  expect(withRepoLink(`Finding.\n\n${zip}`, "")).toBe(`Finding.\n\n${zip}`);
  // RNG findings: the method paragraph right before the code paragraph, once
  expect(withMethodNote(`Finding.\n\n${zip}`)).toBe(`Finding.\n\n${M}${zip}`);
  expect(withMethodNote(`Finding.\n\n${M}${zip}`)).toBe(`Finding.\n\n${M}${zip}`);
  expect(withMethodNote("Finding.")).toBe("Finding.");
  expect(METHOD_NOTE).toContain("[code I developed](https://github.com/The-Metascience-Observatory/metascience-observatory-rng-detector)");
  const old = "These findings were found using a code I developed for finding unreported random number generator usage in scientific papers and datasets. The initial findings from the code were first reviewed by an AI model and then were reviewed by myself personally in detail.";
  expect(withMethodNote(`Finding.\n\n${old}\n\n${zip}`)).toBe(`Finding.\n\n${M}${zip}`);
  expect(repoClosing(url, "Claude Sonnet 5.5")).toBe("[Code to reproduce these findings can be found in this Github repository](https://github.com/o/r). "
    + "Note that the README.md in that repository, which contains more granular information, was written by an AI model, Claude Sonnet 5.5.");
  expect(repoClosing(url)).toMatch(/was written by an AI model\.$/);
  // a draft's own model is kept when its code paragraph is reworded
  expect(withRepoLink(`Finding.\n\n${repoClosing("https://github.com/o/old", "Claude Opus 5.5")}`, url))
    .toBe(`Finding.\n\n${repoClosing(url, "Claude Opus 5.5")}`);
  // no visibility known: the email's own GitHub link is reworded, not dropped
  expect(withRepoLink("Finding.\n\n[On Github you can find code to reproduce these findings.](https://github.com/o/old) Please look.", ""))
    .toBe(`Finding.\n\n${repoClosing("https://github.com/o/old")}`);
  const body = `Dear Ed,\n\nI am writing about X.\n\nFinding.\n\n${zip}\n\nI plan to post about this finding on PubPeer.\n\nBest regards,\n-- Dan`;
  expect(pubpeerMarkdownOf([{ name: "email-1", kind: "email", body, sent: null, citation: { plain: "I am writing about X." } }], url))
    .toEqual({ text: `Finding.\n\n${repoClosing(url)}`, from: "email-1", sent: false });
  expect(pubpeerMarkdownOf([{ name: "email-1", kind: "email", body, sent: null, citation: { plain: "I am writing about X." } }], url, true))
    .toEqual({ text: `Finding.\n\n${M}${repoClosing(url)}`, from: "email-1", sent: false });
});

test("pubpeerMarkdown asks the authors only", () => {
  expect(pubpeerMarkdown("I ask the editors to assess this matter, and the authors to clarify how these values were obtained and to share any relevant raw data and code behind these tables."))
    .toBe("I ask the authors to clarify how these values were obtained and to share any relevant raw data and code behind these tables.");
  expect(pubpeerMarkdown("I ask the editors to assess this matter, and the author to clarify X.")).toBe("I ask the author to clarify X.");
});

test("adjacent code blocks are joined unless languages differ; the on-request sentence goes", () => {
  expect(joinCodeBlocks("A:\n\n```python\nimport numpy as np\n```\n\n```python\nnp.random.seed(42)\n```\n\nB."))
    .toBe("A:\n\n```python\nimport numpy as np\nnp.random.seed(42)\n```\n\nB.");
  const two = "```python\nimport numpy as np\n```\n\n```r\nset.seed(1)\n```";
  expect(joinCodeBlocks(two)).toBe(two);
  const between = "```python\nimport numpy as np\n```\n\nThen:\n\n```python\nx = 1\n```";
  expect(joinCodeBlocks(between)).toBe(between);
  expect(pubpeerMarkdown("    import numpy as np\n\n    np.random.seed(42)")).toBe("```python\nimport numpy as np\nnp.random.seed(42)\n```");
  expect(dropOnRequestAvailability("Values. The Data Availability Statement says the data are available from the corresponding author upon reasonable request.\n\nNext."))
    .toBe("Values.\n\nNext.");
  expect(pubpeerMarkdown("A.\n\nThe Data Availability Statement says the data are available upon request from the first author.\n\nB.")).toBe("A.\n\nB.");
});

test("emailFromMarkdown keeps the email's greeting, citation, plan to post and sign-off; pubpeerMarkdown gives the Markdown back", () => {
  const body = "Dear Editors,\n\nI am writing about X.\n\nOld findings.\n\n    old = 1;\n\nI plan to post this on PubPeer.\n\nBest regards,\n-- Dan";
  const md = "New findings with a [link](https://x.org).\n\nThe MATLAB code:\n\n```matlab\nrng('default');\nu = rand(3, 1);\n```\n\n> *a quote*\n\n![figure](https://i.org/a.png)\n\nI ask the authors to clarify.";
  const out = emailFromMarkdown(md, body, "I am writing about X.");
  expect(out).toBe("Dear Editors,\n\nI am writing about X.\n\nNew findings with a [link](https://x.org).\n\nThe MATLAB code:\n\n"
    + "    rng('default');\n    u = rand(3, 1);\n\n> *a quote*\n\n![figure](https://i.org/a.png)\n\n"
    + "I ask the editors to assess this matter, and the authors to clarify.\n\nI plan to post this on PubPeer.\n\nBest regards,\n-- Dan");
  expect(pubpeerMarkdown(out, "I am writing about X.")).toBe(md);
});
