// The "Failed to fetch" boot script (lib/fetchGuard.ts), run against a fake
// window: an expired Access sign-in, a server that is down, a server that is
// up, another origin, and an abort.
import { test } from "vitest";
import assert from "node:assert/strict";
import vm from "node:vm";
import { FETCH_GUARD, SIGNED_OUT_MESSAGE, UNREACHABLE_MESSAGE } from "../lib/fetchGuard.ts";

function boot(probe) {
  const calls = [];
  const fetch = (input, init) => {
    calls.push([String(input), init]);
    if (String(input) === "/api/me") return probe();
    return Promise.reject(new TypeError("Failed to fetch"));
  };
  const window = { fetch };
  const ctx = { window, location: { href: "https://cleanup.example.org/project/p", origin: "https://cleanup.example.org" }, URL, TypeError, Promise, String };
  vm.runInNewContext(FETCH_GUARD, ctx);
  return { fetch: window.fetch, calls, ctx };
}
const fails = (p) => p.then(() => assert.fail("resolved"), (e) => e);

test("expired sign-in: the probe is redirected, so the error says to reload", async () => {
  const { fetch, calls, ctx } = boot(() => Promise.resolve({ type: "opaqueredirect", status: 0 }));
  const e = await fails(fetch("/api/email-sent", { method: "POST" }));
  assert.ok(e instanceof ctx.TypeError);
  assert.equal(e.message, SIGNED_OUT_MESSAGE);
  assert.equal(e.cause.message, "Failed to fetch");
  assert.equal(calls[1][1].redirect, "manual");
});

test("a 401 from the probe also means signed out", async () => {
  const { fetch } = boot(() => Promise.resolve({ type: "basic", status: 401 }));
  assert.equal((await fails(fetch("/api/x"))).message, SIGNED_OUT_MESSAGE);
});

test("server unreachable: says to try again", async () => {
  const { fetch } = boot(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.equal((await fails(fetch("/api/x"))).message, UNREACHABLE_MESSAGE);
});

test("server up: the original error stands", async () => {
  const { fetch } = boot(() => Promise.resolve({ type: "basic", status: 200 }));
  assert.equal((await fails(fetch("/api/x"))).message, "Failed to fetch");
});

test("other origins and aborts are untouched, and nothing is probed", async () => {
  const { fetch, calls } = boot(() => assert.fail("probed"));
  assert.equal((await fails(fetch("https://elsewhere.example/x"))).message, "Failed to fetch");
  const window2 = { fetch: () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })) };
  vm.runInNewContext(FETCH_GUARD, { window: window2, location: { href: "https://a.example/", origin: "https://a.example" }, URL, TypeError, Promise, String });
  assert.equal((await fails(window2.fetch("/api/x"))).name, "AbortError");
  assert.equal(calls.filter(([u]) => u === "/api/me").length, 0);
});

test("installing twice wraps once", () => {
  const { ctx } = boot(() => Promise.resolve({ status: 200 }));
  const once = ctx.window.fetch;
  vm.runInNewContext(FETCH_GUARD, ctx);
  assert.equal(ctx.window.fetch, once);
});
