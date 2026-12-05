"use client";

import useSWR from "swr";

import { getJson } from "./getJson.ts";

/** Whether this webapp has an optional findings publisher (`/api/publisher`,
 *  lib/publisher.ts). False while loading or on error, so the website buttons
 *  stay hidden unless the server says otherwise. */
export function usePublisher(): boolean {
  const { data } = useSWR<{ enabled?: boolean }>("/api/publisher", (url: string) => getJson<{ enabled?: boolean }>(url), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  return data?.enabled === true;
}
