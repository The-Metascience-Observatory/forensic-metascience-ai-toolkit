// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, expect, test, vi } from "vitest";

import { EmailSentPanel, MarkEmailSentButton, MarkPubpeerDoneButton } from "@/app/project/[project]/review/[slug]/MarkEmailSent";

type Call = { url: string; method: string; body: Record<string, unknown> };
const DRAFT = { uid: "authors_emailed:10.1/x:email-1.json", kind: "authors_emailed", on: "2026-11-17", by: "Dan", source: "draft" };
const MANUAL = { uid: "journal_emailed:10.1/x:manual:2026-11-18", kind: "journal_emailed", on: "2026-11-18", by: "Dan", source: "manual" };

function stub(reply: (c: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url: String(url), method: init?.method || "GET", body: JSON.parse(String(init?.body || "{}")) };
    calls.push(c);
    return Response.json(reply(c));
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MarkEmailSentButton open={open} onToggle={() => setOpen((o) => !o)} />
      <EmailSentPanel project="p" dir="10.1--x" open={open} onClose={() => setOpen(false)} />
    </SWRConfig>
  );
}

test("recorded emails are listed; only a mark made here can be undone here", async () => {
  stub(() => ({ doi: "10.1/x", events: [DRAFT, MANUAL] }));
  render(<Harness />);
  await screen.findByText(/Authors emailed 2026-11-17 by Dan \(draft marked sent\)/);
  expect(document.querySelector("[data-email-sent-list]")!.textContent).toMatch(/Journal emailed 2026-11-18 by Dan/);
  expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
});

test("the form records who was emailed and when, then closes", async () => {
  const calls = stub((c) => c.method === "POST" ? { doi: "10.1/x", events: [MANUAL] } : { doi: "10.1/x", events: [] });
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent" }));
  fireEvent.click(screen.getByLabelText(/authors/));
  fireEvent.change(screen.getByLabelText("Date the email was sent"), { target: { value: "2026-11-10" } });
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")).toMatchObject({
    url: "/api/email-sent", body: { project: "p", dir: "10.1--x", mark: ["journal"], date: "2026-11-10" },
  });
  await screen.findByText(/Journal emailed 2026-11-18/);
  expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
});

test("with nobody ticked there is nothing to record", () => {
  stub(() => ({ events: [] }));
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent" }));
  fireEvent.click(screen.getByLabelText(/journal editors/));
  fireEvent.click(screen.getByLabelText(/authors/));
  expect((screen.getByRole("button", { name: "Record" }) as HTMLButtonElement).disabled).toBe(true);
});

function BothHarness() {
  const [mode, setMode] = useState<"email" | "pubpeer" | null>(null);
  const toggle = (m: "email" | "pubpeer") => setMode((o) => (o === m ? null : m));
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MarkEmailSentButton open={mode === "email"} onToggle={() => toggle("email")} />
      <MarkPubpeerDoneButton open={mode === "pubpeer"} onToggle={() => toggle("pubpeer")} />
      <EmailSentPanel project="p" dir="10.1--x" open={mode !== null} mode={mode || "email"} onClose={() => setMode(null)} />
    </SWRConfig>
  );
}

test("Mark PubPeer done records the post date and lists it with the emails", async () => {
  const POSTED = { uid: "pubpeer_submitted:10.1/x:manual:2026-11-19", kind: "pubpeer_submitted", on: "2026-11-19", by: "Dan", source: "manual" };
  const calls = stub((c) => c.method === "POST" ? { doi: "10.1/x", events: [MANUAL, POSTED] } : { doi: "10.1/x", events: [MANUAL] });
  render(<BothHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Mark PubPeer done" }));
  expect(screen.queryByLabelText(/journal editors/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Date the comment was posted"), { target: { value: "2026-11-19" } });
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")).toMatchObject({
    url: "/api/email-sent", body: { mark: ["pubpeer"], date: "2026-11-19" },
  });
  await screen.findByText(/PubPeer posted 2026-11-19 by Dan/);
  expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2);
});

test("Mark PubPeer done takes the comment's link and lists the mark as a link", async () => {
  const url = "https://pubpeer.com/publications/ABC123#1";
  const POSTED = { uid: "pubpeer_submitted:10.1/x:manual:2026-12-11", kind: "pubpeer_submitted", on: "2026-12-11", by: "Dan", source: "manual", url };
  const calls = stub((c) => c.method === "POST" ? { doi: "10.1/x", events: [POSTED] } : { doi: "10.1/x", events: [] });
  render(<BothHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Mark PubPeer done" }));
  fireEvent.change(screen.getByLabelText("The PubPeer comment's address"), { target: { value: ` ${url} ` } });
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ mark: ["pubpeer"], url });
  const a = await screen.findByRole("link", { name: "PubPeer posted" });
  expect(a.getAttribute("href")).toBe(url);
});
