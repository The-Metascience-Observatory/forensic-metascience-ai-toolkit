// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { DraftPane } from "@/app/project/[project]/review/[slug]/DraftPane";
import type { Draft, DraftKind, DraftsView } from "@/lib/useDrafts";

const EMAIL: Draft = {
  name: "email-20261117-100000.json", kind: "email", created_at: "2026-11-17T10:00:00Z", who: "Dan", model: "opus",
  paper: { title: "A trial", doi: "10.1002/acn3.51800" },
  to: [
    { name: "Ana Rivera", role: "handling editor", email: "ed@uni.es", source_url: "https://uni.es/ed", verified: true, check: "address found on the source page", selected: true },
    { name: "Made up", role: "editor-in-chief", email: "guess@j.org", source_url: "https://j.org", verified: false, check: "address NOT found on the source page", selected: false },
  ],
  cc: [{ email: "yan@uni.edu", selected: true, corresponding: true }],
  subject: "Figure 5", body: "Dear Editors,\n\nFigure 5 matches.", repo_url: "https://github.com/O/R",
  repo_visibility: "PRIVATE", contacts_note: "journal contacts looked up now (1 found)", sent: null,
};
const PUBPEER: Draft = { ...EMAIL, name: "pubpeer-20261117-110000.json", kind: "pubpeer", to: [], subject: "", body: "Figure 5 values equal R draws.", repo_url: "", repo_visibility: "" };
const view = (drafts: Draft[], jobs: Partial<DraftsView["jobs"]> = {}): DraftsView => ({ jobs: { email: null, pubpeer: null, ...jobs }, drafts });

type Call = { url: string; body: Record<string, unknown> };
function stubFetch(reply: (c: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init?.body || "{}")) };
    calls.push(call);
    return Response.json(reply(call));
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

function Harness({ start, kind = "email" }: { start: DraftsView; kind?: DraftKind }) {
  const [v, setV] = useState(start);
  return <DraftPane project="p" dir="10.1--x" kind={kind} view={v} exclude={["f_fp"]} onView={setV} onClose={() => {}} />;
}

test("opening the pane with no draft starts one, with the ruled-out findings named", async () => {
  const running = view([], { email: { kind: "email", state: "starting", steps: [
    { name: "authors", status: "pending", detail: "" }, { name: "contacts", status: "pending", detail: "" },
    { name: "draft", status: "pending", detail: "" }] } });
  const calls = stubFetch(() => running);
  render(<Harness start={view([])} />);
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0]).toMatchObject({ url: "/api/drafts", body: { project: "p", dir: "10.1--x", kind: "email", exclude: ["f_fp"] } });
  await screen.findByText(/Journal editors' addresses/);
  expect(screen.getByText(/takes a few minutes/)).toBeTruthy();
});

test("a job that failed before the pane opened is retried once; a new failure says why and is not retried", async () => {
  const failed = (error: string) => view([], { email: { kind: "email", state: "error", error, steps: [] } });
  const calls = stubFetch(() => failed("claude exited 1"));
  render(<Harness start={failed("nothing to draft from")} />);
  await waitFor(() => expect(calls.length).toBe(1));
  expect(await screen.findByText("claude exited 1")).toBeTruthy();
  await new Promise((r) => setTimeout(r, 20));
  expect(calls.length).toBe(1);
});

test("a draft the model declined shows why, and is not asked for again on its own", async () => {
  const declined = view([], { email: { kind: "email", state: "declined", reason: "The triage note rules the match out.",
    steps: [{ name: "draft", status: "warning", detail: "not drafted (via claude CLI)" }] } });
  const calls = stubFetch(() => declined);
  render(<Harness start={declined} />);
  expect(screen.getByText("Not drafted.")).toBeTruthy();
  expect(screen.getByText(/The triage note rules the match out\./)).toBeTruthy();
  expect(screen.queryByText("No draft yet.")).toBeTruthy();
  await new Promise((r) => setTimeout(r, 20));
  expect(calls.length).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Draft" }));
  await waitFor(() => expect(calls.length).toBe(1));
});

test("unverified addresses start unticked; the mail links follow the ticks", () => {
  stubFetch(() => ({}));
  render(<Harness start={view([EMAIL])} />);
  const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
  expect(boxes.slice(0, 2).map((b) => b.checked)).toEqual([true, false]);
  expect(screen.getByText("unverified").getAttribute("title")).toMatch(/NOT found/);
  const gmail = () => new URL((screen.getByText("Open in Gmail") as HTMLAnchorElement).href);
  expect(gmail().searchParams.get("to")).toBe("ed@uni.es");
  expect(gmail().searchParams.get("cc")).toBe("yan@uni.edu");
  fireEvent.click(boxes[1]);
  expect(gmail().searchParams.get("to")).toBe("ed@uni.es,guess@j.org");
  expect((screen.getByText("Open in mail app") as HTMLAnchorElement).href).toMatch(/^mailto:ed%40uni\.es,guess%40j\.org\?cc=yan%40uni\.edu&subject=Figure%205/);
  expect(screen.getByText(/still private/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy editor emails (2)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy formatted email" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy Markdown for PubPeer" })).toBeTruthy();
});

type Fetched = Call & { init?: RequestInit };
function stubFetchFull(reply: (c: Call) => unknown | Promise<unknown>) {
  const calls: Fetched[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init?.body || "{}")), init };
    calls.push(call);
    const out = await reply(call);
    return out instanceof Response ? out : Response.json(out);
  }));
  return calls;
}
const echo = (c: Call, extra: Partial<Draft> = {}): Draft => ({
  ...EMAIL, body: String(c.body.body), subject: String(c.body.subject), cc: c.body.cc as Draft["cc"],
  edited: { at: new Date().toISOString(), by: "Dan" }, ...extra,
});
const status = () => (document.querySelector("[data-save-status]") as HTMLElement).textContent;
const SLOW = { timeout: 4000 };

test("edits save on their own once typing pauses, and the draft can be marked sent", async () => {
  const calls = stubFetchFull((c) => echo(c, c.body.sent ? { sent: { at: "2026-11-17T12:00:00Z", by: "Dan",
    db: { events: ["journal_emailed", "authors_emailed"], snapshot: { dir: "/site/data", papers: 221 } } } } : {}));
  render(<Harness start={view([EMAIL])} />);
  expect(status()).toBe("All changes saved");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  fireEvent.change(screen.getByLabelText("Email body"), { target: { value: "Shorter." } });
  fireEvent.change(screen.getByLabelText("Add an address"), { target: { value: "new@uni.edu" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(status()).toBe("Unsaved changes");
  expect(calls.length).toBe(0);
  await waitFor(() => expect(calls.length).toBe(1), SLOW);
  expect(calls[0]).toMatchObject({ url: "/api/drafts/save", body: { name: EMAIL.name, body: "Shorter." } });
  expect((calls[0].body.cc as { email: string }[]).map((r) => r.email)).toEqual(["yan@uni.edu", "new@uni.edu"]);
  await waitFor(() => expect(status()).toBe("All changes saved"));
  await new Promise((r) => setTimeout(r, 1500));
  expect(calls.length).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Email sent" }));
  await waitFor(() => expect(calls.length).toBe(2));
  expect(calls[1].body.sent).toBe(true);
  await screen.findByText(/by Dan on 2026-11-17/);
  expect(screen.getByText(/Recorded in the findings database: Journal emailed, Authors emailed\. Findings site data refreshed \(not pushed\)/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls.length).toBe(3));
  expect(calls[2].body.sent).toBe(false);
  await screen.findByRole("button", { name: "Email sent" });
}, 10000);

test("the email opens on its Markdown; Markdown edits rewrite the body, body edits remake the Markdown", async () => {
  const all = stubFetchFull((c) => echo(c, { markdown: (c.body.markdown as string | null) ?? undefined }));
  const saves = () => all.filter((c) => c.url === "/api/drafts/save");
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(<Harness start={view([EMAIL])} />);
  expect(screen.getByRole("tab", { name: "Markdown" }).getAttribute("aria-selected")).toBe("true");
  const md = () => screen.getByLabelText("Markdown") as HTMLTextAreaElement;
  expect(md().value).toMatch(/Figure 5 matches\./);
  expect(md().value).not.toMatch(/Dear Editors/);
  const edited = "## Edited\n\n```matlab\nx = 1;\n```\n\nI ask the authors to share the data.";
  fireEvent.change(md(), { target: { value: edited } });
  await waitFor(() => expect(saves().length).toBe(1), SLOW);
  expect(saves()[0].body).toMatchObject({ markdown: edited,
    body: "Dear Editors,\n\n## Edited\n\n    x = 1;\n\nI ask the editors to assess this matter, and the authors to share the data." });
  fireEvent.click(screen.getByRole("button", { name: "Copy Markdown for PubPeer" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(edited));
  fireEvent.click(screen.getByRole("checkbox", { name: "Preview" }));
  expect(screen.getByRole("heading", { name: "Edited" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Preview" }));
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  const body = screen.getByLabelText("Email body") as HTMLTextAreaElement;
  expect(body.value).toMatch(/^Dear Editors,\n\n## Edited\n\n {4}x = 1;/);
  fireEvent.change(body, { target: { value: "Dear Editors,\n\nNew findings." } });
  await waitFor(() => expect(saves().length).toBe(2), SLOW);
  expect(saves()[1].body.markdown).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Markdown" }));
  expect(md().value).toBe("New findings.");
}, 10000);

test("typing that goes on while a save is in flight is kept, and saved next", async () => {
  let release: () => void = () => {};
  const calls = stubFetchFull((c) => calls.length === 1
    ? new Promise((r) => { release = () => r(echo(c)); }) : echo(c));
  render(<Harness start={view([EMAIL])} />);
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  const box = screen.getByLabelText("Email body") as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "One" } });
  await waitFor(() => expect(calls.length).toBe(1), SLOW);
  fireEvent.change(box, { target: { value: "One two" } });
  release();
  await waitFor(() => expect(status()).toBe("Unsaved changes"));
  expect(box.value).toBe("One two");
  await waitFor(() => expect(calls.length).toBe(2), SLOW);
  expect(calls[1].body.body).toBe("One two");
  await waitFor(() => expect(status()).toBe("All changes saved"));
}, 10000);

test("a failed autosave says so and is not retried until asked or edited", async () => {
  const calls = stubFetchFull(() => Response.json({ error: "disk full" }, { status: 500 }));
  render(<Harness start={view([EMAIL])} />);
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  fireEvent.change(screen.getByLabelText("Email body"), { target: { value: "x" } });
  await waitFor(() => expect(status()).toBe("Not saved"), SLOW);
  expect(screen.getByRole("alert").textContent).toMatch(/Not saved: .*disk full/);
  await new Promise((r) => setTimeout(r, 1500));
  expect(calls.length).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
  await waitFor(() => expect(calls.length).toBe(2));
}, 10000);

test("leaving with unsaved edits saves them on the way out; closing the tab warns", async () => {
  const calls = stubFetchFull((c) => echo(c));
  const { unmount } = render(<Harness start={view([EMAIL])} />);
  const clean = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(clean);
  expect(clean.defaultPrevented).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  fireEvent.change(screen.getByLabelText("Email body"), { target: { value: "Half typed" } });
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  unmount();
  expect(calls.length).toBe(1);
  expect(calls[0].body.body).toBe("Half typed");
  expect(calls[0].init?.keepalive).toBe(true);
});

test("a database failure is shown under a sent email", () => {
  stubFetch(() => ({}));
  render(<Harness start={view([{ ...EMAIL, sent: { at: "2026-11-17T12:00:00Z", by: "Dan", db: { error: "The findings database was not updated: connection refused" } } }])} />);
  expect(screen.getByRole("alert").textContent).toMatch(/connection refused/);
});

test("a PubPeer draft has no recipients to send to, only the authors to notify", () => {
  stubFetch(() => ({}));
  render(<Harness kind="pubpeer" start={view([EMAIL, PUBPEER])} />);
  expect(screen.queryByText(/To: journal/)).toBeNull();
  expect(screen.queryByText("Open in Gmail")).toBeNull();
  expect(screen.getByText(/notify authors/)).toBeTruthy();
  expect((screen.getByLabelText("PubPeer comment") as HTMLTextAreaElement).value).toBe(PUBPEER.body);
  expect((screen.getByText("Open on PubPeer") as HTMLAnchorElement).href).toBe("https://pubpeer.com/search?q=10.1002%2Facn3.51800");
  expect(screen.getByRole("button", { name: "Copy comment" })).toBeTruthy();
});
