# AgentGratuity — Architecture

This document records the Phase 1 research into Pi's extension APIs, the engineering decisions that followed, and how the code is organized. Everything here was verified against the pinned harness version, not against older examples.

## Pinned harness

| | |
|---|---|
| Package | `@earendil-works/pi-coding-agent` **1.8.0** (with `pi-ai`, `pi-tui`, `pi-agent-core` 1.8.0) |
| Node | ≥ 22.19.0 (Pi's own engine requirement) |
| Repository | <https://github.com/earendil-works/pi> (`packages/coding-agent`) |

**Finding:** the package was renamed. The legacy `@mariozechner/pi-coding-agent` stops at 0.73.1 (0.74.2 on the `legacy-node20` tag). Pi maps the legacy import names to the same modules, but this project imports only the `@earendil-works/*` names.

Validation against 1.8.0 was done three ways:

1. `tsc --noEmit` against the published `.d.ts` files.
2. Integration tests that run a real `AgentSession` through Pi's SDK, with the real `anthropic-messages` adapter talking to a local mock server (`tests/integration`).
3. A manual run of the real interactive `pi` binary in tmux with the extension loaded via `-e` and via `pi install` of the packed tarball. That run caught a crash the SDK tests could not (see "TUI focus" below).

## Pi APIs used, and what was verified

### Lifecycle and settling

Pi 1.8.0 has an explicit settled-task event, so no combination of events is needed:

```
input → before_agent_start → agent_start → turns → agent_end ─┬─(retry / compaction retry / queued follow-up)→ agent_start …
                                                               └→ agent_before_settle → agent_settled
```

- **`agent_end` is not final.** Pi may retry, compact and retry, or run queued messages after it. AgentGratuity ends a task only on **`agent_settled`** (`event.aborted` reports Escape).
- **`agent_settled` handlers are awaited** before Pi resolves its idle state (`AgentSession._emitAgentSettled`). A tip prompt awaited inside the handler would stall Pi, so the handler only records the task and schedules the prompt with `setTimeout(0)`. Before showing it, the scheduled callback re-checks `ctx.isIdle()` and `!ctx.hasPendingMessages()`.
- **Task boundary.** `before_agent_start` fires *before* the user message is appended (`AgentSession._prepareRun`), so `sessionManager.getLeafId()` at that moment marks where the task's transcript begins. The task id is `<sessionId>:<id of the first user entry after the marker>`. That id is stable across `/reload`.
- **Who started it.** The `input` event carries `source: "interactive" | "rpc" | "extension"` and `streamingBehavior` (undefined when idle). Only idle, non-extension input marks the next run as user-originated. Steering and follow-ups during a run stay inside the current task.

### Usage accounting

- Usage is read from **`message_end`** for assistant messages. That event carries the finalized message; `message_update` (streaming) is ignored.
- `toolResult` messages can carry `usage` that Pi merges from model calls made inside tools (codemode, subagents). These are counted as `nested-tool`.
- `session_compact` exposes `compactionEntry.usage`. It is counted only while a task is active, so a manual `/compact` while idle does not create a gratuity opportunity.
- **Deduplication:** each record is keyed by object identity (WeakSet) and a content key (`role|timestamp|responseId|provider|model|toolCallId`). Either match rejects the record.
- **Retries:** a failed attempt produces an error assistant message (with whatever usage the provider reported, often zero). It is counted because it is real consumption. The task's `failed` flag follows the **last** response, so a successful retry is not a failed task. A test covers this; an earlier version got it wrong.

**Provider semantics** (from the pi-ai 1.8.0 adapter sources):

| Field | Meaning |
|---|---|
| `input` | Uncached input. Anthropic reports it that way; the OpenAI adapters subtract `cached_tokens` and `cache_write_tokens` from `input_tokens`. |
| `cacheRead`, `cacheWrite` | Separate counts. |
| `reasoning` | A subset of `output`; never added again. |
| `totalTokens` | **Inconsistent.** Anthropic: the sum of all four components. OpenAI Responses: the provider's `total_tokens`. Bedrock: the provider total, or `input + output` as a fallback. |
| `cost.total` | Provider-billed when `totalFromProvider`, otherwise a catalog estimate. |

The usage adapter (`src/core/usage.ts`) therefore **recomputes the total from components** and falls back to `totalTokens` only when no breakdown exists.

**Gratuity basis.** The default `"fresh"` basis is `input + output + cacheWrite`. Agent loops re-read the same cached prefix on every turn, so including cache reads would make the basis grow with the number of turns rather than with the work done (in the integration fixture, 24k of 54k total tokens are cache reads). `"all"` is available in config. The tip screen always shows every component and labels the basis.

### Inference

- `ctx.modelRegistry.streamSimple(model, { systemPrompt, messages }, options)` resolves auth (including OAuth and extension-registered providers) and returns a stream whose `.result()` is the final `AssistantMessage` with `usage` and `stopReason`.
- **Output cap:** `maxTokens` is forwarded to a provider-side limit by these APIs: `anthropic-messages`, `openai-completions`, `openai-responses`, `azure-openai-responses`, `openai-codex-responses`, `google-generative-ai`, `google-vertex`, `mistral-conversations`, `bedrock-converse-stream`. Any other API (custom provider protocols, `pi-messages`, virtual models) cannot be verified, so **gratuities are disabled** for it and `/gratuity` explains why.
- **Reasoning is off by default.** For Anthropic and Bedrock, `adjustMaxTokensForThinking()` returns `min(maxTokens + thinkingBudget, model.maxTokens)`, which would raise the output cap above the approved amount. With `reasoning` omitted, `streamSimple` sends `thinkingEnabled: false`. The opt-in `insiderTipReasoning` setting is honoured only for `REASONING_WITHIN_CAP_APIS` (`openai-responses`, `azure-openai-responses`, `openai-codex-responses`): their adapters forward `maxTokens` to `max_output_tokens` unchanged whatever the effort, and `max_output_tokens` includes reasoning tokens. The level is clamped with `clampThinkingLevel`, and the minimum output cap rises to 1,024 so thinking cannot crowd out the answer.
- `maxRetries: 0`: SDK-level retries could spend more than the user approved.
- `cacheRetention: "none"`: a one-off request gains nothing from writing a cache entry.
- `clampMaxTokensToContext()` in pi-ai can only *lower* the cap, which is safe.
- OpenAI Responses enforces a minimum of 16 output tokens. Our minimum is 256.
- Errors: `streamSimple` throws synchronously when auth is missing, and otherwise ends the stream with `stopReason: "error" | "aborted"`. All of these are handled.

### UI

- `ctx.ui.custom(factory, { blocked })` replaces the editor with a component until `done()` is called. It is available only in `ctx.mode === "tui"`; in RPC mode it returns `undefined`.
- **TUI focus (crash found in manual testing):** Pi's TUI assigns `component.focused = true/false` (the `Focusable` protocol). A read-only getter named `focused` on the tip selector crashed Pi with `TypeError: Cannot set property focused`. The component now has a writable `focused` field, and a regression test covers it.
- `BorderedLoader` (cancellable with Esc) is used for insider-tip progress. It depends on Pi's global theme, which the interactive TUI initializes. SDK hosts must call `initTheme()`; the test harness does.
- Keyboard: the injected `KeybindingsManager` handles `tui.select.confirm` and `tui.select.cancel`; `matchesKey` handles arrows, Tab, and Space.
- Width: every rendered line goes through `visibleWidth`/`truncateToWidth`. Tests render at widths from 12 to 200 columns.

### Persistence and accounting

- `pi.appendEntry(customType, data)` writes a session entry that **does not enter LLM context**. `pi.registerEntryRenderer` draws it in the transcript. Receipts with the insider-tip text, and lasting reactions, live here, inside the session file the user already owns.
- **Info notifications replace each other.** In the TUI, `ctx.ui.notify(…, "info")` goes to a single status slot (`InteractiveMode.showStatus`) that the next info notification overwrites. Reactions that must survive (welcome back, benefits expired) are therefore posted as a custom entry (`agentgratuity-reaction`); only short-lived ones use `notify`. Found in manual TUI testing.
- `pi.appendUsage({ kind: "agentgratuity-insider-tip", ... })` adds the insider tip's usage to Pi's footer cost, `/session` stats, and per-model breakdown. Verified in the TUI: the footer went from `↑22k ↓4.0k` to `↑24k ↓4.3k`.
- The local JSONL store lives at `getAgentDir()/agentgratuity/receipts.jsonl`. `getAgentDir()` honours `PI_CODING_AGENT_DIR`. The file is created with mode `0600`.
- Config is at `getAgentDir()/agentgratuity/config.json`. It is global only: project-local config would need project-trust handling and adds nothing for this feature.

### Commands, modes, and sessions

- `pi.registerCommand` handlers receive `ExtensionCommandContext` with `waitForIdle()`; `/gratuity` waits for idle before offering. `/gratuity warm` and `/gratuity boost` are subcommands of the same command (with argument completions) and go to `GratuityController.offerPerk()`.
- `/gratuity-receipt` writes a fenced, colourless receipt with Pi's exported `copyToClipboard`, falling back to a panel if the clipboard is unavailable. Only receipt metadata is copied.
- Status keys: `agentgratuity` shows active perks; `agentgratuity-nudge` holds the `autoPromptStyle: "status"` hint. The hint is cleared on `before_agent_start`, when a tip screen opens, and on `session_shutdown`.
- Modes: `tui` (full experience), `rpc` (`/gratuity` works through `select`/`confirm`/`input` dialogs; no automatic prompts), `json` and `print` (no UI; nothing happens).
- Session replacement (`/new`, `/resume`, `/fork`, `/reload`) emits `session_shutdown` and then creates a **new extension instance** and emits `session_start`. All state lives in the instance. `session_shutdown` aborts any in-flight insider-tip request through a shutdown `AbortSignal`, and a generation counter discards stale scheduled prompts.
- Spent tasks are restored on `session_start` from receipt entries across **all** entries, not just the current branch: tokens spent on an abandoned branch are still spent.

## Code layout

```
extensions/agentgratuity.ts      Pi entry point (default export factory), listed in package.json "pi.extensions"
src/core/                        Harness-agnostic, no Pi imports
  types.ts                       Shared types (usage, config, receipts, tasks)
  usage.ts                       Usage adapter + per-task ledger with dedupe
  gratuity.ts                    Percentage/limit math, custom-amount parser
  budget.ts                      Estimation, request planning, AuthorizedBudget (one request)
  perks.ts                       Perk tiers, thinking-level math, cache-refresh planning (pure)
  lifecycle.ts                   GratuityFlow state machine, TaskTracker, TaskRegistry
  stats.ts                       Statistics aggregation
src/reactions/lines.ts           The agent's canned reactions (pure, seeded by an injectable random source)
src/review/                      Harness-agnostic insider-tip request
  context.ts                     Bounded context selection with untrusted-data tagging
  prompts.ts                     Insider-tip system prompt + structured-output parser
  reviewer.ts                    runReview(): one request via an InferencePort
src/controller.ts                Orchestrates offer → select → confirm → insider tip → perks → receipt via ports
src/storage/                     JSON config (validated) and JSONL receipts (allowlist serializer)
src/ui/                          Pure renderers (tip screen, receipt, stats) + TipSelector component
src/adapters/pi/                 Everything Pi-specific
  adapter.ts                     Runtime state, stores, entry renderer, environment checks
  lifecycle.ts                   Event wiring
  inference.ts                   InferencePort over modelRegistry.streamSimple, provider gating
  transcript.ts                  Session entries → transcript items
  ui.ts                          GratuityUI over ctx.ui (custom components / dialogs)
  perks.ts                       PerkPort: cache-warming override, thinking boost, welcome-back detection
  commands.ts                    Slash commands
```

A future adapter (OpenCode, Claude Code, Codex) implements `GratuityUI`, `InferencePort`, optionally `PerkPort`, a transcript source, and event wiring, then reuses `src/core`, `src/review`, `src/storage`, and `src/controller.ts` unchanged.

## State machines

Two cooperating machines (`src/core/lifecycle.ts`):

```
TaskTracker:   IDLE ⇄ TRACKING            (runStarting / settle)

GratuityFlow:  IDLE → AWAITING_GRATUITY ─┬→ IDLE                       declined / dismissed
                                         └→ GRATUITY_APPROVED ─┬→ IDLE  approved but cannot run (no inference)
                                                               └→ REVIEWING ─┬→ RECEIPT → IDLE
                                                                             └→ IDLE    failed / cancelled
```

They are separate because Pi can start new work (an RPC client, another extension) while a tip prompt or insider-tip request is open. Tracking must keep counting that work without disturbing the gratuity in progress. Invalid transitions throw.

Guarantees and where they are enforced:

| Guarantee | Mechanism |
|---|---|
| At most one automatic prompt per task | `TaskRegistry.claimAutoPrompt` |
| At most one execution per approved gratuity | `AuthorizedBudget.beginRequest()` (single request) + `TaskRegistry.claimSpend` (one spend per task, restored from session on reload) |
| No inference without approval | `runReview` is reachable only after selection, plus confirmation when `requireConfirmation` is on |
| No perks without delivery | Perks are granted only after the insider tip completes; failed or cancelled requests grant nothing |
| No recursive prompts | The insider tip is a direct registry call, not an agent run, so it emits no lifecycle events; `GratuityFlow` refuses `AWAITING` while busy; receipts are `appendEntry` (no turn) |
| No duplicate accounting | Ledger dedupe by identity + key; only `message_end` is read |
| No interference with the agent | Notification-only handlers; the prompt is deferred until idle |
| Clean cancellation | Esc in the loader, session shutdown, and timeout all abort the request; outcomes are recorded as `cancelled` or `failed: timeout` |
| Session isolation | State lives per extension instance; generation counter; shutdown abort |

## Budget enforcement

For an approved budget **B** (`src/core/budget.ts`):

1. **Context selection:** the insider-tip context may use `inputAllowance(B)`: `B` minus an output reserve (`max(256, 35% of B)`, capped by the model's max output), limited by the context window, divided by the 1.15 safety margin. The system prompt is subtracted.
2. **Estimate:** 3 characters per token (more conservative than Pi's 3.5), plus 32 tokens of overhead, times 1.15.
3. **Output cap:** `min(B − estimatedInput, model.maxTokens, contextWindow − estimatedInput − 1024)`. If that is below 256, no request is made and the user is told that nothing was spent.
4. **One request.** `AuthorizedBudget` permits exactly one. Unused allowance is reported, never spent.
5. **Reconciliation:** actual usage comes from the provider. If actual input exceeded the estimate and the total went over **B**, the receipt shows `overBudgetTokens`. It is never hidden.

| Quantity | Enforceable? |
|---|---|
| Output tokens (including OpenAI-family reasoning) | **Yes**, provider-side via `maxTokens` |
| Number of requests | **Yes**: one, no retries |
| Input tokens | **No**, estimated before sending; context is trimmed to fit |
| Cost | **No**, an upper-bound estimate from catalog prices; actual cost comes from the provider when reported |

## Perks

Perks are harness features a gratuity switches on. They are quoted when the tip screen opens, re-checked when granted, and granted only after the insider tip arrives. `/gratuity warm` and `/gratuity boost` grant one perk without an insider tip: always confirmed (whatever `requireConfirmation` says), no inference, no gratuity receipt. Memory retention cannot be granted again while active, so its refresh allowance cannot be reset. Tiers (`src/core/perks.ts`) map the effective percentage to perks; custom token amounts count by the percentage they represent.

### Memory retention (prompt-cache warming)

Pi 1.8.0 ships a `CacheWarmer` (`dist/core/cache-warmer.js`, policy in pi-ai `cache-warming.js`):

- After each real request it schedules a refresh at `min(0.9 × TTL, TTL − 10 s)`: 270 s for Anthropic's 5-minute cache. A refresh replays the last request with `maxTokens: 1`, `maxRetries: 0`, `disableContinuation: true`.
- Before each refresh it computes `expectedSavings = continuationProbability × missCost − warmCost`. While idle, `continuationProbability` is a fixed **0.15** (Pi's own measurement). It refreshes only if the savings are at least **$0.05**.
- Extensions get a `cache_warming_decision` event and may return `{ action: "warm" | "stop" }`. The last handler's answer wins (`ExtensionRunner.emitCacheWarmingDecision`).
- Idle warming always stops **30 minutes** after the run's last real request (`CACHE_WARMING_MAX_IDLE_AGE_MS`). The extension cannot extend this.
- A `"stop"` ends the run until the next real request.
- Cache lifetimes come from `model.promptCache` (`short`/`long` seconds). In Pi 1.8.0's catalog only Anthropic models have them (300 s / 3600 s).
- Every refresh is recorded with `appendUsage("cache_warm", …)`, with the note `"extension override"` when an extension changed the decision.

A gratuity is evidence that the user is coming back. AgentGratuity therefore turns Pi's `"stop"` into `"warm"`, up to the number of refreshes quoted in the confirmation, and leaves Pi's own `"warm"` decisions alone without charging them to the tip. The perk ends when the next task starts. The first response of that task shows whether the cache was still warm (`cacheRead ≥ cacheWrite`), which picks the "welcome back" or "have we met?" reaction.

Edge cases:

- If Pi decides `"stop"` while the user is still on the tip screen (more than 4.5 minutes for a 5-minute cache), the warm run is over. The grant re-check notices this and refuses the perk ("the cache went cold while you were deciding").
- With 1-hour retention, the first refresh would fall after the 30-minute idle limit, so the perk is reported as not needed.
- `cacheWarming` settings other than `"idle"` make the perk unavailable.

### Extra thinking

- `pi.setThinkingLevel(level)` from an extension is **not persisted** to settings. It only records a `thinking_level_change` session entry. Pi clamps the level to `getSupportedThinkingLevels(model)`.
- The boost picks the next supported level. From `off` it skips `minimal`, which barely thinks.
- It applies to the next run. When that run settles, the previous level is restored, but only if the level is still the boosted one.
- `thinking_level_select` fires asynchronously for every change. A change to anything other than the boosted level is the user's choice: the boost is dropped and nothing is restored.
- On `session_shutdown` the level is restored, so `/reload` doesn't leave a boost behind. If Pi crashes, the boosted level stays in the session's thinking-level entries.
- While the boosted run is active, `setWorkingMessage` and `setHiddenThinkingLabel` show "Thinking harder (tipped)…". `setStatus("agentgratuity", …)` shows active perks in the footer.

### What perks cost

Only the insider tip is bounded by the tip amount.

- **Memory retention** costs one cache read of the whole prompt plus one output token per refresh. Its quoted maximum is `refreshes × warmCost` (from `evaluateCacheWarming`).
- **Extra thinking** is not boundable in advance.

Both are listed separately in the confirmation before approval.

## Reactions

`src/reactions/lines.ts` holds the canned lines: tipped, top tier, absurd amount, tip and decline streaks, decline, welcome back, forgotten, nothing to add, openers, tip-screen subtitles, the cosmetic "large party" notice (by tool-call count), and standalone-perk lines. They are free and deterministic given the random source, and they can be turned off with `reactions: false`. Decline reactions only comment; nothing about service changes. A test checks that decline lines never threaten worse service.

## Insider-tip safety

- Context is a selected subset: user requests, the final assistant response, edit/write tool arguments (as diffs), shell commands with their output (often test results), and a one-line count of other tools. Intermediate assistant chatter and **file contents returned by read tools are not sent**.
- Every block is wrapped in `<untrusted_*>` tags, and content that tries to close a wrapper tag is neutralized. The system prompt instructs the model to treat tagged content as data.
- The request declares no tools. The model cannot modify files or run commands.
- The prompt asks for what the final response did *not* say, grounded in the transcript, and allows an explicit `NOTHING:` answer so the model is not pushed to invent something.
- Output is parsed for `TIP [VERIFIED|SPECULATIVE]:` lines. If parsing fails, the text is still shown, the receipt says tips could not be counted, and counts are never guessed.

## Known limitations

- **Input size is estimated, not enforced.** Tokenizers vary. The safety margin makes overage rare, and the receipt reports any overage that does happen.
- **Hidden reasoning on Gemini:** whether thinking tokens count against `maxOutputTokens` depends on the model. The cap is still passed.
- **Manual `/gratuity` applies to tasks completed in the current extension instance.** After `/reload` or a session switch, earlier tasks can no longer be tipped (but they stay protected against double spending).
- **RPC mode:** no automatic prompts; `/gratuity` uses plain dialogs.
- **Cost:** uses catalog prices unless the provider reports billed cost. Models with zero catalog prices show "cost could not be determined".
- **Same model:** the active model gives the insider tip about its own work, from a selected transcript rather than its live context. Choosing another model is on the roadmap.
- **Memory retention is Anthropic-only** in Pi 1.8.0's catalog, and limited by Pi's 30-minute idle window.
- **Thinking-boost cost is not capped.**
