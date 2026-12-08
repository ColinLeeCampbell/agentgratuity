import { describe, expect, it } from "vitest";
import { calculateGratuity, parseCustomGratuity } from "../../src/core/gratuity.ts";

const limits = { minGratuityTokens: 256, maxGratuityTokens: 16000 };

describe("calculateGratuity", () => {
  it.each([
    [30000, 18, 5400],
    [30000, 20, 6000],
    [30000, 25, 7500],
    [12345, 18, 2222], // floor(2222.1)
  ])("basis %i at %i%% -> %i tokens", (basis, percent, expected) => {
    expect(calculateGratuity(basis, { kind: "percent", percent }, limits)?.requestedTokens).toBe(expected);
  });

  it("raises small amounts to the minimum and reports it", () => {
    const a = calculateGratuity(1000, { kind: "percent", percent: 18 }, limits);
    expect(a).toMatchObject({ requestedTokens: 256, unclampedTokens: 180, limitedBy: "min", percentage: 18 });
  });

  it("caps large amounts at the maximum", () => {
    const a = calculateGratuity(1_000_000, { kind: "percent", percent: 25 }, limits);
    expect(a).toMatchObject({ requestedTokens: 16000, unclampedTokens: 250000, limitedBy: "max" });
  });

  it("clamps fixed token amounts", () => {
    expect(calculateGratuity(500, { kind: "tokens", tokens: 4000 }, limits)?.requestedTokens).toBe(4000);
    expect(calculateGratuity(500, { kind: "tokens", tokens: 99999 }, limits)?.requestedTokens).toBe(16000);
    expect(calculateGratuity(500, { kind: "tokens", tokens: 10 }, limits)?.requestedTokens).toBe(256);
  });

  it("returns nothing for no tip and invalid input", () => {
    expect(calculateGratuity(30000, { kind: "none" }, limits)).toBeUndefined();
    expect(calculateGratuity(30000, { kind: "percent", percent: 0 }, limits)).toBeUndefined();
    expect(calculateGratuity(30000, { kind: "percent", percent: 101 }, limits)).toBeUndefined();
    expect(calculateGratuity(30000, { kind: "tokens", tokens: 1.5 }, limits)).toBeUndefined();
    expect(calculateGratuity(Number.NaN, { kind: "percent", percent: 20 }, limits)).toBeUndefined();
  });
});

describe("parseCustomGratuity", () => {
  it.each([
    ["15%", { kind: "percent", percent: 15 }],
    [" 12.5 % ", { kind: "percent", percent: 12.5 }],
    ["15", { kind: "percent", percent: 15 }],
    ["100", { kind: "percent", percent: 100 }],
    ["4000", { kind: "tokens", tokens: 4000 }],
    ["4,000 tokens", { kind: "tokens", tokens: 4000 }],
    ["4k", { kind: "tokens", tokens: 4000 }],
    ["4.5K", { kind: "tokens", tokens: 4500 }],
    ["300t", { kind: "tokens", tokens: 300 }],
    ["", { kind: "none" }],
    ["0", { kind: "none" }],
    ["none", { kind: "none" }],
  ])("%j", (input, selection) => {
    expect(parseCustomGratuity(input)).toEqual({ ok: true, selection });
  });

  it.each(["150%", "-5", "abc", "4000.5", "0%5", "1e9"])("rejects %j", (input) => {
    expect(parseCustomGratuity(input).ok).toBe(false);
  });
});
