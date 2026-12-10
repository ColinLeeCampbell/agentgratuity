import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { GratuityConfig, PerkThresholds } from "../core/types.ts";

export const DEFAULT_CONFIG: Readonly<GratuityConfig> = Object.freeze({
  enabled: true,
  autoPrompt: true,
  autoPromptStyle: "modal",
  percentages: [18, 20, 25],
  minTaskTokens: 1000,
  minGratuityTokens: 256,
  maxGratuityTokens: 16000,
  defaultPercentage: 20,
  mode: "insider-tip",
  gratuityBasis: "fresh",
  showEstimatedCost: true,
  persistReceipts: true,
  promptOnFailure: false,
  requestTimeoutMs: 120000,
  requireConfirmation: true,
  perks: Object.freeze({ memoryRetention: 20, thinkingBoost: 25, extraInsiderTips: 25 }) as PerkThresholds,
  reactions: true,
  insiderTipReasoning: "off",
  largePartyToolCalls: 20,
});

const PERK_KEYS = ["memoryRetention", "thinkingBoost", "extraInsiderTips"] as const;

/** Hard bounds. Values outside them are rejected in favour of the default. */
const LIMITS = {
  maxGratuityTokensCeiling: 1_000_000,
  timeoutMin: 5_000,
  timeoutMax: 30 * 60_000,
} as const;

export interface ConfigValidation {
  config: GratuityConfig;
  /** Human-readable problems that were recovered from. */
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate an arbitrary value as configuration. Every invalid or missing field falls back
 * to its default; the rest of the configuration is kept. Never throws.
 */
export function validateConfig(raw: unknown): ConfigValidation {
  const warnings: string[] = [];
  const config: GratuityConfig = {
    ...DEFAULT_CONFIG,
    percentages: [...DEFAULT_CONFIG.percentages],
    perks: { ...DEFAULT_CONFIG.perks },
  };
  if (raw === undefined) return { config, warnings };
  if (!isRecord(raw)) {
    warnings.push("Configuration is not a JSON object; using defaults.");
    return { config, warnings };
  }

  const bool = (key: keyof GratuityConfig) => {
    const value = raw[key];
    if (value === undefined) return;
    if (typeof value === "boolean") (config as unknown as Record<string, unknown>)[key] = value;
    else warnings.push(`"${key}" must be true or false; using ${String(DEFAULT_CONFIG[key])}.`);
  };
  const int = (key: keyof GratuityConfig, min: number, max: number) => {
    const value = raw[key];
    if (value === undefined) return;
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
      (config as unknown as Record<string, unknown>)[key] = value;
    } else {
      warnings.push(
        `"${key}" must be an integer from ${min} to ${max}; using ${String(DEFAULT_CONFIG[key])}.`,
      );
    }
  };

  bool("enabled");
  bool("autoPrompt");
  bool("showEstimatedCost");
  bool("persistReceipts");
  bool("promptOnFailure");
  bool("requireConfirmation");
  bool("reactions");
  int("minTaskTokens", 0, Number.MAX_SAFE_INTEGER);
  int("minGratuityTokens", 1, LIMITS.maxGratuityTokensCeiling);
  int("maxGratuityTokens", 1, LIMITS.maxGratuityTokensCeiling);
  int("requestTimeoutMs", LIMITS.timeoutMin, LIMITS.timeoutMax);

  if (config.minGratuityTokens > config.maxGratuityTokens) {
    warnings.push(
      `"minGratuityTokens" (${config.minGratuityTokens}) exceeds "maxGratuityTokens" (${config.maxGratuityTokens}); using defaults for both.`,
    );
    config.minGratuityTokens = DEFAULT_CONFIG.minGratuityTokens;
    config.maxGratuityTokens = DEFAULT_CONFIG.maxGratuityTokens;
  }

  if (raw.percentages !== undefined) {
    const value = raw.percentages;
    const valid =
      Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 5 &&
      value.every((p) => typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 100);
    if (valid) config.percentages = [...new Set(value as number[])].sort((a, b) => a - b);
    else warnings.push('"percentages" must be 1-5 numbers greater than 0 and at most 100; using 18, 20, 25.');
  }

  if (raw.defaultPercentage !== undefined) {
    const value = raw.defaultPercentage;
    if (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100) {
      config.defaultPercentage = value;
    } else {
      warnings.push(
        `"defaultPercentage" must be greater than 0 and at most 100; using ${DEFAULT_CONFIG.defaultPercentage}.`,
      );
    }
  }

  if (raw.mode !== undefined && raw.mode !== "insider-tip") {
    warnings.push('"mode" must be "insider-tip" (the only mode in this version); using "insider-tip".');
  }
  if (raw.perks !== undefined) {
    if (!isRecord(raw.perks)) {
      warnings.push('"perks" must be an object; using defaults.');
    } else {
      for (const key of PERK_KEYS) {
        const value = raw.perks[key];
        if (value === undefined) continue;
        if (
          value === false ||
          (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100)
        )
          config.perks[key] = value;
        else
          warnings.push(
            `"perks.${key}" must be a percentage (greater than 0, at most 100) or false; using ${String(DEFAULT_CONFIG.perks[key])}.`,
          );
      }
      for (const key of Object.keys(raw.perks)) {
        if (!(PERK_KEYS as readonly string[]).includes(key)) warnings.push(`Unknown perk "${key}" ignored.`);
      }
    }
  }
  if (raw.insiderTipReasoning !== undefined) {
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh"];
    if (typeof raw.insiderTipReasoning === "string" && levels.includes(raw.insiderTipReasoning))
      config.insiderTipReasoning = raw.insiderTipReasoning as GratuityConfig["insiderTipReasoning"];
    else warnings.push(`"insiderTipReasoning" must be one of ${levels.join(", ")}; using "off".`);
  }
  if (raw.autoPromptStyle !== undefined) {
    if (raw.autoPromptStyle === "modal" || raw.autoPromptStyle === "status")
      config.autoPromptStyle = raw.autoPromptStyle;
    else warnings.push('"autoPromptStyle" must be "modal" or "status"; using "modal".');
  }
  if (raw.largePartyToolCalls !== undefined) {
    const value = raw.largePartyToolCalls;
    if (value === false || (typeof value === "number" && Number.isInteger(value) && value >= 1))
      config.largePartyToolCalls = value;
    else
      warnings.push(
        `"largePartyToolCalls" must be a whole number of at least 1, or false; using ${String(DEFAULT_CONFIG.largePartyToolCalls)}.`,
      );
  }
  if (raw.gratuityBasis !== undefined) {
    if (raw.gratuityBasis === "fresh" || raw.gratuityBasis === "all")
      config.gratuityBasis = raw.gratuityBasis;
    else warnings.push('"gratuityBasis" must be "fresh" or "all"; using "fresh".');
  }

  const known = new Set(Object.keys(DEFAULT_CONFIG));
  for (const key of Object.keys(raw)) {
    if (!known.has(key) && key !== "$schema") warnings.push(`Unknown setting "${key}" ignored.`);
  }
  return { config, warnings };
}

/** Parse a single "key value" edit from /gratuity-config set. */
export function parseConfigValue(key: string, value: string): unknown {
  if ((key.startsWith("perks.") || key === "largePartyToolCalls") && value.trim() === "off") return false;
  const trimmed = value.trim();
  if (key === "percentages") {
    return trimmed
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((part) => Number(part.replace(/%$/, "")));
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export class ConfigStore {
  constructor(private readonly path: string) {}

  get filePath(): string {
    return this.path;
  }

  /** Load and validate. A missing file yields defaults; unreadable JSON yields defaults plus a warning. */
  async load(): Promise<ConfigValidation> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return validateConfig(undefined);
      return { ...validateConfig(undefined), warnings: [`Could not read ${this.path}; using defaults.`] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ...validateConfig(undefined), warnings: [`${this.path} is not valid JSON; using defaults.`] };
    }
    return validateConfig(parsed);
  }

  /** Atomically write a validated configuration. */
  async save(config: GratuityConfig): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    await rename(tmp, this.path);
  }

  /** Apply a partial update, validating the merged result. Rejected fields are reported, not written. */
  async update(patch: Record<string, unknown>): Promise<ConfigValidation> {
    const current = await this.load();
    const next: Record<string, unknown> = { ...current.config };
    for (const [key, value] of Object.entries(patch)) {
      // "perks.memoryRetention" edits one nested field.
      if (key.startsWith("perks.")) next.perks = { ...current.config.perks, [key.slice(6)]: value };
      else next[key] = value;
    }
    const merged = validateConfig(next);
    await this.save(merged.config);
    return merged;
  }
}
