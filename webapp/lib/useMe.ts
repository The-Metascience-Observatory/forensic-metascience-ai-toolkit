"use client";

import useSWR from "swr";

import { getJson } from "./getJson.ts";

/** The signed-in user as the server sees them (`/api/me`). Local mode
 *  answers `role: "admin"`; while loading or on error, `me` is undefined and
 *  callers show the least-privileged view. `readOnly` is a view-only account
 *  (role "viewer"): it reads what a reviewer reads and the server refuses its
 *  every change, so the pages switch the write controls off. It is false
 *  while loading, so a reviewer's buttons do not flicker. */
export type Me = {
  mode: "local" | "hosted";
  email: string | null;
  name: string | null;
  role: "admin" | "reviewer" | "viewer";
  projects: string[];
};

export const VIEW_ONLY_HINT = "Your account is view-only";

export function useMe(): { me: Me | undefined; isAdmin: boolean; readOnly: boolean } {
  const { data } = useSWR<Me>("/api/me", (url: string) => getJson<Me>(url), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  return { me: data, isAdmin: data?.role === "admin", readOnly: data?.role === "viewer" };
}
