import { describe, expect, it } from "vitest";
import { convert, evaluate, format } from "../src/features/productivity/calc";
import { bytes, duration, rate } from "../src/utils/format";

describe("calculator", () => {
  it("respects precedence and parentheses", () => {
    expect(evaluate("1+2*3")).toBe(7);
    expect(evaluate("(1+2)*3")).toBe(9);
    expect(evaluate("2^3^2")).toBe(512);
    expect(evaluate("-2^2")).toBe(-4);
    expect(evaluate("10 % 4")).toBe(2);
  });
  it("supports functions and constants", () => {
    expect(evaluate("sqrt(16)+abs(-2)")).toBe(6);
    expect(evaluate("round(pi*100)")).toBe(314);
    expect(evaluate("log(1000)")).toBeCloseTo(3);
  });
  it("rejects anything that is not arithmetic", () => {
    expect(() => evaluate("alert(1)")).toThrow();
    expect(() => evaluate("1+")).toThrow();
    expect(() => evaluate("(1+2")).toThrow();
    expect(() => evaluate("constructor")).toThrow();
  });
  it("formats results without float noise", () => {
    expect(format(0.1 + 0.2)).toBe("0.3");
    expect(format(1e20)).toBe("1e+20");
  });
});

describe("unit conversion", () => {
  it("converts data sizes and temperatures", () => {
    expect(convert("Data size", 1, "GiB", "MiB")).toBe(1024);
    expect(convert("Data size", 1, "GB", "GiB")).toBeCloseTo(0.9313, 4);
    expect(convert("Temperature", 100, "°C", "°F")).toBeCloseTo(212);
    expect(convert("Temperature", 0, "K", "°C")).toBeCloseTo(-273.15);
  });
});

describe("formatting", () => {
  it("formats bytes, rates and durations", () => {
    expect(bytes(0)).toBe("0 B");
    expect(bytes(1536)).toBe("1.5 KiB");
    expect(bytes(5 * 1024 ** 3)).toBe("5.0 GiB");
    expect(rate(2048)).toBe("2.0 KiB/s");
    expect(duration(90061)).toBe("1d 1h");
    expect(duration(3700)).toBe("1h 1m");
  });
});
