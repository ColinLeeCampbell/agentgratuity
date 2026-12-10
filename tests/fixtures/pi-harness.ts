import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSession,
  DefaultResourceLoader,
  type ExtensionUIContext,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  initTheme,
} from "@earendil-works/pi-coding-agent";
import { type PiRuntime, createAgentGratuity } from "../../src/adapters/pi/adapter.ts";
import { TipSelector } from "../../src/ui/tip-selector.ts";
import { type MockServer, startMockAnthropic } from "./mock-anthropic.ts";

export const MOCK_PROVIDER = "mock-anthropic";
export const MOCK_MODEL = "mock-claude";

/** Scripted user behaviour for the fake TUI. */
export interface UserScript {
  /** Keys sent to the tip selector, e.g. ["\r"] to accept the default 20%. */
  tipKeys: string[][];
  confirm: boolean[];
  input: (string | undefined)[];
  /** Abort the review loader as soon as it appears (simulates Esc). */
  cancelReview: boolean;
}

export interface Harness {
  session: AgentSession;
  server: MockServer;
  runtime: PiRuntime;
  /** Every extension instance created (Pi creates a new one on reload / session replacement). */
  runtimes: PiRuntime[];
  dataDir: string;
  cwd: string;
  script: UserScript;
  notifications: string[];
  /** Latest status-line text per key (ctx.ui.setStatus). */
  statuses: Map<string, string | undefined>;
  /** Every value ever set for a status key, in order. */
  statusHistory(key: string): (string | undefined)[];
  tipScreens: TipSelector[];
  /** Text written to the clipboard by /gratuity-receipt. */
  clipboard: string[];
  offers: Promise<unknown>[];
  /** Send a cache-warming decision through Pi's real extension runner, as its CacheWarmer does. */
  cacheWarmingDecision(action: "warm" | "stop", warmCost?: number): Promise<"warm" | "stop">;
  /** Wait for every gratuity flow started so far to finish. */
  settle(): Promise<void>;
  dispose(): Promise<void>;
}

const fakeTheme = {
  fg: (_c: string, t: string) => t,
  bg: (_c: string, t: string) => t,
  bold: (t: string) => t,
  italic: (t: string) => t,
  underline: (t: string) => t,
  strikethrough: (t: string) => t,
  style: (t: string) => t,
};

const fakeKeybindings = {
  matches: (data: string, id: string) =>
    (id === "tui.select.confirm" && data === "\r") || (id === "tui.select.cancel" && data === "\x1b"),
};

function fakeUI(h: {
  script: UserScript;
  notifications: string[];
  statuses: Map<string, string | undefined>;
  statusLog: [string, string | undefined][];
  tipScreens: TipSelector[];
}): ExtensionUIContext {
  const fakeTui = { requestRender: () => {}, terminal: { rows: 40, columns: 100 } };
  const ui: Partial<ExtensionUIContext> = {
    notify: (message: string) => {
      h.notifications.push(message);
    },
    setStatus: (key: string, text: string | undefined) => {
      h.statuses.set(key, text);
      h.statusLog.push([key, text]);
    },
    confirm: async () => h.script.confirm.shift() ?? false,
    input: async () => h.script.input.shift(),
    select: async () => undefined,
    custom: (async (factory: (...args: unknown[]) => unknown) =>
      new Promise((resolve) => {
        const done = (value: unknown) => resolve(value as never);
        Promise.resolve(factory(fakeTui, fakeTheme, fakeKeybindings, done)).then((component) => {
          if (component instanceof TipSelector) {
            h.tipScreens.push(component);
            component.render(100);
            for (const key of h.script.tipKeys.shift() ?? ["\x1b"]) component.handleInput(key);
          } else if (h.script.cancelReview) {
            setTimeout(() => (component as { handleInput(d: string): void }).handleInput("\x1b"), 20);
          }
        });
      })) as ExtensionUIContext["custom"],
  };
  return new Proxy(ui as ExtensionUIContext, {
    get: (target, prop) => (prop in target ? target[prop as keyof ExtensionUIContext] : () => undefined),
  });
}

export async function createHarness(
  options: {
    mode?: "tui" | "print";
    script?: Partial<UserScript>;
    config?: object;
    /** Overrides for the mock model definition (e.g. reasoning, promptCache). */
    model?: Record<string, unknown>;
  } = {},
): Promise<Harness> {
  // The interactive TUI initializes the global theme; SDK sessions do not. BorderedLoader needs it.
  initTheme(undefined, false);
  const clipboard: string[] = [];
  const root = await mkdtemp(join(tmpdir(), "agentgratuity-it-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  const dataDir = join(root, "data");
  const server = await startMockAnthropic();
  const { mkdir } = await import("node:fs/promises");
  await mkdir(agentDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "notes.txt"), "hello from the project\n");
  if (options.config) {
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "config.json"), JSON.stringify(options.config));
  }
  const modelsPath = join(agentDir, "models.json");
  await writeFile(
    modelsPath,
    JSON.stringify({
      providers: {
        [MOCK_PROVIDER]: {
          baseUrl: server.baseUrl,
          api: "anthropic-messages",
          apiKey: "test-key-not-real",
          models: [
            {
              id: MOCK_MODEL,
              name: "Mock Claude",
              reasoning: false,
              input: ["text"],
              cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
              contextWindow: 200000,
              maxTokens: 8192,
              ...options.model,
            },
          ],
        },
      },
    }),
  );

  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath });
  const model = modelRuntime.getModel(MOCK_PROVIDER, MOCK_MODEL);
  if (!model) throw new Error("mock model not registered");

  let runtime: PiRuntime | undefined;
  const runtimes: PiRuntime[] = [];
  const offers: Promise<unknown>[] = [];
  const track = (r: PiRuntime) => {
    const original = r.offer.bind(r);
    r.offer = (...args) => {
      const p = original(...args);
      offers.push(p);
      return p;
    };
  };
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false, keepRecentTokens: 1 },
    retry: { enabled: true, maxRetries: 2 },
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "You are a test assistant.",
    extensionFactories: [
      (pi) => {
        runtime = createAgentGratuity(pi, {
          dataDir,
          env: {},
          isTTY: () => true,
          copy: async (text) => {
            clipboard.push(text);
          },
        });
        runtimes.push(runtime);
        track(runtime);
      },
    ],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    tools: ["read"],
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });

  const script: UserScript = { tipKeys: [], confirm: [], input: [], cancelReview: false, ...options.script };
  const h = {
    script,
    notifications: [] as string[],
    statuses: new Map<string, string | undefined>(),
    statusLog: [] as [string, string | undefined][],
    tipScreens: [] as TipSelector[],
  };
  await session.bindExtensions(
    options.mode === "print" ? { mode: "print" } : { uiContext: fakeUI(h), mode: "tui" },
  );
  if (!runtime) throw new Error("extension did not load");

  return {
    session,
    server,
    runtime,
    runtimes,
    dataDir,
    cwd,
    script,
    notifications: h.notifications,
    statuses: h.statuses,
    statusHistory: (key) => h.statusLog.filter(([k]) => k === key).map(([, v]) => v),
    tipScreens: h.tipScreens,
    clipboard,
    cacheWarmingDecision: (action, warmCost = 0.01) => {
      const runner = (
        session as unknown as {
          _extensionRunner: {
            emitCacheWarmingDecision(event: object): Promise<"warm" | "stop">;
          };
        }
      )._extensionRunner;
      return runner.emitCacheWarmingDecision({
        type: "cache_warming_decision",
        action,
        warmCost,
        missCost: 0.1,
        continuationProbability: 0.15,
      });
    },
    offers,
    async settle() {
      // The automatic prompt is scheduled with setTimeout(0) after agent_settled.
      await new Promise((r) => setTimeout(r, 20));
      await Promise.all(offers);
    },
    async dispose() {
      session.dispose();
      await server.close();
    },
  };
}
