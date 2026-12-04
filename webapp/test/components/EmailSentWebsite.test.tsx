// @vitest-environment jsdom
// The green list beside "Mark email sent" also says when the paper was added
// to the website, and by whom (Dan, 2026-12-04).
import { render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, test, vi } from "vitest";

import { EmailSentPanel } from "@/app/project/[project]/review/[slug]/MarkEmailSent";

afterEach(() => vi.unstubAllGlobals());

function show(view: object) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(view))));
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <EmailSentPanel project="p" dir="d" open={false} onClose={() => {}} />
  </SWRConfig>);
}

test("added to website, with the day and the person, before the marks", async () => {
  show({ doi: "10.1/x", website: [{ project: "a", project_title: "A", by: "Dan Elton", on: "2026-12-04", display_from: "2026-12-04" }],
    events: [{ uid: "pubpeer_submitted:10.1/x:manual:2026-12-04", kind: "pubpeer_submitted", on: "2026-12-04", by: "Dan Elton", source: "manual" }] });
  const list = await screen.findByText(/Added to website/);
  expect(list.textContent).toBe("Added to website 2026-12-04 by Dan Elton");
  expect(list.closest("[data-email-sent-list]")!.textContent).toMatch(/^Added to website 2026-12-04 by Dan Elton · PubPeer posted 2026-12-04 by Dan Elton/);
});

test("a later display date is named", async () => {
  show({ website: [{ project: "a", by: "Dan", on: "2026-12-04", display_from: "2026-12-11" }], events: [] });
  expect((await screen.findByText(/Added to website/)).textContent).toBe("Added to website 2026-12-04 by Dan (shown from 2026-12-11)");
});
