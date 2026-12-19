import { describe, expect, it } from "vitest";
import { href } from "../src/hooks/useRoute";

describe("href", () => {
  it("links to a module alone", () => {
    expect(href("processes")).toBe("#/processes");
    expect(href("processes", {})).toBe("#/processes");
  });
  it("adds parameters and drops empty ones", () => {
    expect(href("network", { tab: "ports", q: 8080 })).toBe("#/network?tab=ports&q=8080");
    expect(href("logs", { unit: "ssh.service", grep: "", x: null, y: undefined })).toBe("#/logs?unit=ssh.service");
  });
  it("escapes values", () => {
    const h = href("logs", { grep: "a&b=c d" });
    expect(new URLSearchParams(h.split("?")[1]).get("grep")).toBe("a&b=c d");
  });
});
