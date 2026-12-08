import { describe, expect, it } from "vitest";
import { TaskUsageLedger, basisTokens, normalizeUsage } from "../../src/core/usage.ts";

const cost = (total: number, fromProvider?: boolean) => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total,
  totalFromProvider: fromProvider,
});

describe("normalizeUsage", () => {
  it("sums components and ignores a disagreeing provider total", () => {
    // Bedrock-style: provider total covers input+output only.
    const u = normalizeUsage({
      input: 100,
      output: 50,
      cacheRead: 1000,
      cacheWrite: 10,
      totalTokens: 150,
      cost: cost(0.01),
    });
    expect(u).toMatchObject({
      input: 100,
      output: 50,
      cacheRead: 1000,
      cacheWrite: 10,
      total: 1160,
      costUsd: 0.01,
    });
  });

  it("falls back to the reported total when no breakdown exists", () => {
    expect(normalizeUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 42 })?.total).toBe(
      42,
    );
    expect(normalizeUsage({ totalTokens: 42 })?.total).toBe(42);
  });

  it("keeps reasoning as a subset of output", () => {
    const u = normalizeUsage({
      input: 1,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 50,
      totalTokens: 11,
    });
    expect(u?.reasoning).toBe(10);
    expect(u?.total).toBe(11);
  });

  it("rejects missing or malformed metadata", () => {
    expect(normalizeUsage(undefined)).toBeUndefined();
    expect(normalizeUsage({})).toBeUndefined();
    expect(normalizeUsage({ input: -5, output: Number.NaN })).toBeUndefined();
  });

  it("records whether cost came from the provider", () => {
    expect(normalizeUsage({ input: 1, output: 1, cost: cost(0.5, true) })?.costFromProvider).toBe(true);
    expect(normalizeUsage({ input: 1, output: 1, cost: cost(0.5) })?.costFromProvider).toBe(false);
  });
});

describe("TaskUsageLedger", () => {
  const usage = (input: number, output: number, cacheRead = 0) => ({
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    totalTokens: 0,
    cost: cost(0),
  });

  it("accumulates multiple responses", () => {
    const ledger = new TaskUsageLedger();
    ledger.record(usage(100, 20, 500), {
      identity: { key: "a" },
      source: "assistant",
      provider: "p",
      model: "m",
    });
    ledger.record(usage(50, 30, 600), {
      identity: { key: "b" },
      source: "assistant",
      provider: "p",
      model: "m",
    });
    const snap = ledger.snapshot();
    expect(snap).toMatchObject({
      input: 150,
      output: 50,
      cacheRead: 1100,
      total: 1300,
      records: 2,
      models: ["p/m"],
    });
  });

  it("rejects the same object and the same key twice", () => {
    const ledger = new TaskUsageLedger();
    const msg = { usage: usage(10, 10) };
    expect(ledger.record(msg.usage, { identity: { object: msg, key: "k" }, source: "assistant" })).toBe(true);
    expect(ledger.record(msg.usage, { identity: { object: msg }, source: "assistant" })).toBe(false);
    expect(ledger.record(usage(10, 10), { identity: { object: {}, key: "k" }, source: "assistant" })).toBe(
      false,
    );
    expect(ledger.snapshot().total).toBe(20);
  });

  it("counts records with missing usage without inventing tokens", () => {
    const ledger = new TaskUsageLedger();
    ledger.record(undefined, { identity: { key: "x" }, source: "assistant" });
    expect(ledger.snapshot()).toMatchObject({ total: 0, records: 1, recordsMissingUsage: 1 });
    expect(ledger.snapshot().costUsd).toBeUndefined();
  });
});

describe("basisTokens", () => {
  it("excludes cache reads for the fresh basis", () => {
    const ledger = new TaskUsageLedger();
    ledger.record(
      { input: 100, output: 50, cacheRead: 10_000, cacheWrite: 25 },
      { identity: { key: "1" }, source: "assistant" },
    );
    const snap = ledger.snapshot();
    expect(basisTokens(snap, "fresh")).toBe(175);
    expect(basisTokens(snap, "all")).toBe(10_175);
  });
});
