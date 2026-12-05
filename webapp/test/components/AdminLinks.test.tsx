// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const me = vi.hoisted(() => ({ isAdmin: false }));
vi.mock("@/lib/useMe", () => ({ useMe: () => ({ me: undefined, isAdmin: me.isAdmin }) }));

import { AdminLinks } from "@/app/AdminLinks";

afterEach(() => { me.isAdmin = false; });

test("admins get a Local files link in the top bar", () => {
  me.isAdmin = true;
  render(<AdminLinks />);
  expect(screen.getByRole("link", { name: "Local files" }).getAttribute("href")).toBe("/files");
});

test("reviewers do not see it", () => {
  render(<AdminLinks />);
  expect(screen.queryByRole("link", { name: "Local files" })).toBeNull();
  expect(screen.getByRole("link", { name: "Settings" })).toBeTruthy();
});
