// @vitest-environment jsdom
// A view-only account (role "viewer"): the pages show what is recorded and
// offer no way to change it. The server refuses the writes whatever the page
// does (test/routeGuard.test.mjs); these cover what the page offers.
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { WriteLock } from "@/app/components/WriteLock";
import { DraftPane } from "@/app/project/[project]/review/[slug]/DraftPane";
import { PaperVerdictButtons } from "@/app/project/[project]/review/[slug]/PaperVerdictButtons";
import type { Draft, DraftsView } from "@/lib/useDrafts";

const EMAIL: Draft = {
  name: "email-20261117-100000.json", kind: "email", created_at: "2026-11-17T10:00:00Z", who: "Dan", model: "opus",
  paper: { title: "A trial", doi: "10.1002/acn3.51800" },
  to: [{ name: "Ana Rivera", role: "handling editor", email: "ed@uni.es", source_url: "https://uni.es/ed", verified: true, check: "found", selected: true }],
  cc: [{ email: "yan@uni.edu", selected: true, corresponding: true }],
  subject: "Figure 5", body: "Dear Editors,\n\nFigure 5 matches.", repo_url: "", repo_visibility: "",
  contacts_note: "", sent: null,
};
const view = (drafts: Draft[]): DraftsView => ({ jobs: { email: null, pubpeer: null }, drafts });

let calls: string[];
beforeEach(() => {
  calls = [];
  window.localStorage.setItem("metascience.reviewer", "Vera");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { calls.push(String(url)); return Response.json({}); }));
});
afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

test("WriteLock disables what is inside it only when locked", () => {
  const onClick = vi.fn();
  const { rerender, container } = render(<WriteLock locked={false}><button onClick={onClick}>Go</button></WriteLock>);
  expect(container.querySelector("fieldset")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(onClick).toHaveBeenCalledTimes(1);
  rerender(<WriteLock locked><button onClick={onClick}>Go</button></WriteLock>);
  expect((container.querySelector("fieldset[data-write-lock]") as HTMLFieldSetElement).disabled).toBe(true);
  // A browser sends no click to a button in a disabled fieldset; jsdom does,
  // so the test reads the state the browser acts on.
  expect(screen.getByRole("button", { name: "Go" }).matches(":disabled")).toBe(true);
});

test("a viewer sees the verdicts given and cannot give one", () => {
  render(<PaperVerdictButtons readOnly onVerdict={() => {}} paper={{
    verdict: "true_issue", verdicts: [{ reviewer: "Dan", verdict: "true_issue", at: "2026-11-18T14:02:00Z" }] }} />);
  expect(screen.getByText(/Dan: Actual issue/)).toBeTruthy();
  for (const b of screen.getAllByRole("button")) expect(b.matches(":disabled")).toBe(true);
});

test("a viewer's draft pane starts no draft when there is none", async () => {
  render(<DraftPane readOnly project="p" dir="10.1--x" kind="email" view={view([])} exclude={[]} onView={() => {}} onClose={() => {}} />);
  expect(screen.getByText("No draft yet.")).toBeTruthy();
  await new Promise((r) => setTimeout(r, 30));
  expect(calls.filter((u) => u.startsWith("/api/drafts"))).toEqual([]);
  expect(screen.queryByRole("button", { name: /^Draft/ })).toBeNull();
});

test("a viewer reads an existing draft; nothing can be edited, sent or saved", async () => {
  const { container } = render(<DraftPane readOnly project="p" dir="10.1--x" kind="email" view={view([EMAIL])} exclude={[]}
                                          onView={() => {}} onClose={() => {}} />);
  expect((screen.getByLabelText("Markdown") as HTMLTextAreaElement).matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByRole("tab", { name: "Email body" }));
  const body = screen.getByLabelText("Email body") as HTMLTextAreaElement;
  expect(body.value).toMatch(/Figure 5 matches/);
  expect(body.matches(":disabled")).toBe(true);
  expect((screen.getByLabelText("Subject") as HTMLInputElement).matches(":disabled")).toBe(true);
  expect(screen.queryByText("Open in Gmail")).toBeNull();
  expect(screen.queryByRole("button", { name: "Email sent" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Draft again/ })).toBeNull();
  expect(container.querySelector("[data-draft-view-only]")?.textContent).toMatch(/Not marked sent.*view-only/);
  await new Promise((r) => setTimeout(r, 30));
  expect(calls.filter((u) => u.startsWith("/api/drafts"))).toEqual([]);
});
