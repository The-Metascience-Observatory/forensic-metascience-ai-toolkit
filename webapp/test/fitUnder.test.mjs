import { describe, expect, it } from "vitest";
import { fitUnder } from "../app/project/[project]/images/[item]/summary/ExportPng";

// A stand-in encoder: bytes follow the pixel count, PNG 4/px, JPEG 1/px at
// quality 1 falling with quality.
const encode = async (c, type, q = 1) => ({ size: Math.round(c.width * c.height * (type === "image/png" ? 4 : q)) });
const resize = (c, f) => ({ width: Math.round(c.width * f), height: Math.round(c.height * f) });
const fit = (w, h, max) => fitUnder({ width: w, height: h }, max, encode, resize);

describe("fitUnder", () => {
  it("keeps the PNG when it fits", async () => {
    const r = await fit(100, 100, 50_000);
    expect(r).toMatchObject({ ext: "png", width: 100, change: "" });
  });
  it("uses the best full-size JPEG that fits before scaling", async () => {
    const r = await fit(1000, 1000, 900_000);
    expect(r).toMatchObject({ ext: "jpg", width: 1000, height: 1000 });
    expect(r.change).toContain("quality 90");
    expect(r.blob.size).toBeLessThanOrEqual(900_000);
  });
  it("scales down only when no full-size JPEG fits", async () => {
    const r = await fit(4000, 3000, 2_900_000);
    expect(r.ext).toBe("jpg");
    expect(r.width).toBeLessThan(4000);
    expect(r.width / r.height).toBeCloseTo(4 / 3, 2);
    expect(r.blob.size).toBeLessThanOrEqual(2_900_000);
    expect(r.blob.size).toBeGreaterThan(2_000_000); // not shrunk far past the limit
  });
});
