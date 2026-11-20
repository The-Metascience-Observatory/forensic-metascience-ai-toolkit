// @vitest-environment jsdom
import React from "react";
import { render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/", query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.query),
}));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
import { ProjectCrumb } from "@/app/ProjectCrumb";

afterEach(() => { nav.path = "/"; nav.query = ""; });

const sub = () => document.querySelector("[data-subfolder-crumb]")?.textContent ?? null;

test("names the subfolder chosen in the papers list", () => {
  nav.path = "/project/rng"; nav.query = "view=findings&group=screen_artefacts";
  render(<ProjectCrumb />);
  expect(sub()).toBe("|subfolder: screen_artefacts");
});

test("names the subfolder a review was opened in", () => {
  nav.path = "/project/rng/review/p1"; nav.query = "dir=x&folder=likely_innocent";
  render(<ProjectCrumb />);
  expect(sub()).toBe("|subfolder: likely_innocent");
});

test("the top level and All name no subfolder", () => {
  nav.path = "/project/rng"; nav.query = "group=top";
  const { unmount } = render(<ProjectCrumb />);
  expect(sub()).toBeNull();
  unmount();
  nav.query = "group=";
  render(<ProjectCrumb />);
  expect(sub()).toBeNull();
});
