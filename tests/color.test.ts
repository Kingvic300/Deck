import { describe, expect, it } from "vitest";
import { contrast, readableAccent } from "../src/utils/color";

describe("readableAccent", () => {
  it("keeps the default accent on the dark theme", () => {
    expect(readableAccent("#3cc8dc", "#151516", true).accent).toBe("#3cc8dc");
  });
  it("reaches 4.5:1 as text and under its ink, in both themes", () => {
    for (const a of ["#3cc8dc", "#4fbf8b", "#7c9dff", "#e2b25b", "#f07a80", "#8d97ab", "#000000", "#ffffff"]) {
      for (const [bg, dark] of [["#1c1c1e", true], ["#f3f3f4", false]] as const) {
        const r = readableAccent(a, bg, dark);
        expect(contrast(r.accent, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(r.accent, r.ink)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
