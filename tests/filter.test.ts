import { describe, expect, it } from "vitest";
import { matcher } from "../src/utils/filter";

describe("matcher", () => {
  it("matches everything when the query is blank", () => {
    expect(matcher("")("anything")).toBe(true);
    expect(matcher("   ")("anything")).toBe(true);
  });
  it("ignores case, accents and surrounding spaces", () => {
    expect(matcher("  RESUME ")("Résumé.pdf")).toBe(true);
  });
  it("needs every word, in any order and any field", () => {
    const m = matcher("manager network");
    expect(m("NetworkManager", "Network Manager")).toBe(true);
    expect(m("network", null, "session manager")).toBe(true);
    expect(m("network")).toBe(false);
  });
  it("matches numbers", () => {
    expect(matcher("543")(5432, "postgres")).toBe(true);
  });
});
