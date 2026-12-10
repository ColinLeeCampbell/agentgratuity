import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { aggregateStats } from "../../core/stats.ts";
import type { GratuityConfig } from "../../core/types.ts";
import { DEFAULT_CONFIG, parseConfigValue } from "../../storage/config.ts";
import { shareableReceipt } from "../../ui/receipt.ts";
import { HELP_LINES, renderHistory, renderStats } from "../../ui/statistics.ts";
import { plainStyle, type Style } from "../../ui/style.ts";
import type { PiRuntime } from "./adapter.ts";
import { themeStyle } from "./ui.ts";

/** Show read-only multi-line output: a closable panel in TUI, a notification elsewhere. */
async function showPanel(ctx: ExtensionCommandContext, build: (style: Style) => string[]): Promise<void> {
  if (ctx.mode === "tui") {
    await ctx.ui.custom<void>((_tui, theme, keybindings, done) => {
      const style = themeStyle(theme);
      const lines = [...build(style), "", style.dim("Enter or Esc to close")];
      return {
        render: (width: number) => lines.map((l) => truncateToWidth(l, width)),
        invalidate: () => {},
        handleInput: (data: string) => {
          if (
            keybindings.matches(data, "tui.select.cancel") ||
            keybindings.matches(data, "tui.select.confirm") ||
            matchesKey(data, "q")
          ) {
            done(undefined);
          }
        },
      };
    });
    return;
  }
  if (ctx.hasUI) ctx.ui.notify(build(plainStyle).join("\n"), "info");
}

/** Settable keys; perks are edited one at a time as "perks.<name>". */
const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG).flatMap((k) =>
  k === "perks" ? Object.keys(DEFAULT_CONFIG.perks).map((p) => `perks.${p}`) : [k],
);

function readKey(config: GratuityConfig, key: string): unknown {
  if (key.startsWith("perks.")) return (config.perks as unknown as Record<string, unknown>)[key.slice(6)];
  return (config as unknown as Record<string, unknown>)[key];
}

function describeConfig(config: GratuityConfig, path: string): string[] {
  return [
    "AgentGratuity settings",
    `File: ${path}`,
    "",
    ...Object.entries(config).flatMap(([key, value]) =>
      key === "perks"
        ? Object.entries(value as Record<string, unknown>).map(
            ([perk, at]) => `${`perks.${perk}`.padEnd(22)} ${at === false ? "off" : `at ${String(at)}%`}`,
          )
        : [`${key.padEnd(22)} ${Array.isArray(value) ? value.join(", ") : String(value)}`],
    ),
    "",
    "Change with: /gratuity-config set <key> <value>   Reset with: /gratuity-config reset",
  ];
}

export function registerCommands(pi: ExtensionAPI, runtime: PiRuntime): void {
  pi.registerCommand("gratuity", {
    description: "Open a gratuity prompt for the latest task; 'warm' or 'boost' buys just that perk",
    getArgumentCompletions: (prefix: string) => {
      const items = [
        { value: "warm", label: "warm — memory retention only (keep the cache warm while you're away)" },
        { value: "boost", label: "boost — extra thinking on your next task only" },
      ].filter((i) => i.value.startsWith(prefix.trim()));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      if (!ctx.hasUI) return;
      if (!runtime.config.enabled) {
        ctx.ui.notify("AgentGratuity is disabled. Enable it with /gratuity-config set enabled true.", "info");
        return;
      }
      const sub = args.trim().toLowerCase();
      if (sub === "warm" || sub === "boost") {
        await ctx.waitForIdle();
        await runtime.offerPerk(ctx, sub === "warm" ? "memoryRetention" : "thinkingBoost");
        return;
      }
      if (sub !== "") {
        ctx.ui.notify("Usage: /gratuity [warm | boost]", "warning");
        return;
      }
      await ctx.waitForIdle();
      const task = runtime.registry.latest();
      if (!task) {
        ctx.ui.notify("No completed task is eligible for a gratuity yet.", "info");
        return;
      }
      await runtime.offer(ctx, task, "manual");
    },
  });

  pi.registerCommand("gratuity-stats", {
    description: "Display lifetime gratuity statistics",
    handler: async (_args, ctx) => {
      const { receipts, skipped } = await runtime.receiptStore.readAll();
      await showPanel(ctx, (style) => {
        const lines = renderStats(aggregateStats(receipts), style);
        if (skipped > 0) lines.push(style.warning(`${skipped} unreadable receipt line(s) skipped.`));
        return lines;
      });
    },
  });

  pi.registerCommand("gratuity-history", {
    description: "Display recent gratuity receipts",
    handler: async (args, ctx) => {
      const n = Number.parseInt(args.trim(), 10);
      const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 100) : 10;
      const receipts = await runtime.receiptStore.recent(limit);
      await showPanel(ctx, (style) => renderHistory(receipts, style));
    },
  });

  pi.registerCommand("gratuity-receipt", {
    description: "Copy a gratuity receipt for sharing (1 = latest)",
    handler: async (args, ctx) => {
      const n = Number.parseInt(args.trim() || "1", 10);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        if (ctx.hasUI) ctx.ui.notify("Usage: /gratuity-receipt [1-100] (1 = latest)", "warning");
        return;
      }
      const receipt = (await runtime.receiptStore.recent(n))[n - 1];
      if (!receipt) {
        if (ctx.hasUI) ctx.ui.notify("No receipt to share. Nothing has been tipped or declined yet.", "info");
        return;
      }
      // Metadata only: the insider-tip text never leaves the session.
      const text = shareableReceipt(receipt, plainStyle);
      try {
        await (runtime.options.copy ?? copyToClipboard)(text);
        if (ctx.hasUI) ctx.ui.notify("Receipt copied to the clipboard. Insider tips not included.", "info");
      } catch {
        await showPanel(ctx, () => text.split("\n"));
      }
    },
  });

  const setAutoPrompt = (value: boolean) => async (_args: string, ctx: ExtensionCommandContext) => {
    const result = await runtime.configStore.update({
      autoPrompt: value,
      ...(value ? { enabled: true } : {}),
    });
    runtime.config = result.config;
    if (ctx.hasUI) {
      ctx.ui.notify(
        value
          ? "Automatic gratuity prompts enabled."
          : "Automatic gratuity prompts disabled. /gratuity still works.",
        "info",
      );
    }
  };
  pi.registerCommand("gratuity-enable", {
    description: "Enable automatic gratuity prompts",
    handler: setAutoPrompt(true),
  });
  pi.registerCommand("gratuity-disable", {
    description: "Disable automatic gratuity prompts",
    handler: setAutoPrompt(false),
  });

  pi.registerCommand("gratuity-config", {
    description: "View or edit AgentGratuity settings",
    getArgumentCompletions: (prefix: string) => {
      const options = ["set", "reset", ...CONFIG_KEYS.map((k) => `set ${k}`)];
      const items = options.filter((o) => o.startsWith(prefix)).map((o) => ({ value: o, label: o }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const [sub, key, ...rest] = args.trim().split(/\s+/);
      if (sub === "reset") {
        await runtime.configStore.save({
          ...DEFAULT_CONFIG,
          percentages: [...DEFAULT_CONFIG.percentages],
          perks: { ...DEFAULT_CONFIG.perks },
        });
        await runtime.loadConfig();
        if (ctx.hasUI) ctx.ui.notify("AgentGratuity settings reset to defaults.", "info");
        return;
      }
      if (sub === "set") {
        if (!key || rest.length === 0 || !CONFIG_KEYS.includes(key)) {
          if (ctx.hasUI)
            ctx.ui.notify(
              `Usage: /gratuity-config set <key> <value>. Keys: ${CONFIG_KEYS.join(", ")}`,
              "warning",
            );
          return;
        }
        const result = await runtime.configStore.update({ [key]: parseConfigValue(key, rest.join(" ")) });
        runtime.config = result.config;
        runtime.configWarnings = result.warnings;
        if (ctx.hasUI) {
          if (result.warnings.length > 0) ctx.ui.notify(result.warnings.join(" "), "warning");
          else ctx.ui.notify(`${key} = ${JSON.stringify(readKey(result.config, key))}`, "info");
        }
        return;
      }
      await showPanel(ctx, () => [
        ...describeConfig(runtime.config, runtime.configStore.filePath),
        ...(runtime.configWarnings.length > 0 ? ["", ...runtime.configWarnings] : []),
      ]);
    },
  });

  pi.registerCommand("gratuity-help", {
    description: "Display AgentGratuity commands",
    handler: async (_args, ctx) => {
      await showPanel(ctx, (style) => HELP_LINES.map((l, i) => (i === 0 ? style.bold(l) : l)));
    },
  });
}
