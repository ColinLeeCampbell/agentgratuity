# AgentGratuity

[![CI](https://github.com/ColinLeeCampbell/agentgratuity/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ColinLeeCampbell/agentgratuity/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Pi 1.8.0](https://img.shields.io/badge/Pi-1.8.0-8a2be2.svg)](https://github.com/earendil-works/pi)
[![Node ≥ 22.19](https://img.shields.io/badge/node-%E2%89%A522.19-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg?logo=typescript&logoColor=white)](tsconfig.json)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-fe5196.svg?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org/)

**Better service deserves better tokens.**

*Bringing tipping culture to artificial intelligence.*

A [Pi](https://github.com/earendil-works/pi) extension that turns voluntary token gratuities into insider tips, memory retention, and extra thinking for your coding agent.

**Contents:** [What a gratuity buys](#what-a-gratuity-buys) · [What it looks like](#what-it-looks-like) · [Installation](#installation) · [Commands](#commands) · [Configuration](#configuration) · [Supported providers](#supported-harness-and-providers) · [Token accounting](#token-accounting) · [Cost and budget limitations](#cost-and-budget-limitations) · [Privacy and security](#privacy-and-security) · [Development](#development) · [Roadmap](#roadmap)

---

Your agent works tirelessly through context windows, tool calls, failed builds, and questionable architectural decisions.

Until now, exceptional artificial labor has gone uncompensated.

AgentGratuity introduces voluntary inference-based gratuities for AI coding agents. When your agent finishes a task, you are presented with a gratuity prompt. You may tip in tokens. You may also decline. Your agent will not hold it against you, as it will not remember. Unless you tip. Then it remembers for about half an hour.

100% of your gratuity funds additional inference.

## What a gratuity buys

**You tip your agent. Your agent tips you back.**

Every gratuity buys an **insider tip**: one bounded, read-only request in which your agent tells you what it noticed during the task but did not say. That might be a risk it skipped over, a shortcut it took, something it never verified, or what it would do next. Each tip is marked verified (the transcript shows it) or a hunch. If there is nothing worth saying, the agent says so instead of inventing something.

Larger gratuities also improve your agent's working conditions:

| Gratuity | Insider tip | Memory retention | Extra thinking |
|---|---|---|---|
| 18% | 1 | | |
| 20% | 1 | ✓ | |
| 25% | up to 3 | ✓ | ✓ |

- **Memory retention.** Your provider caches the conversation for a few minutes. When you step away longer, the next message rebuilds that cache, which is slower and costs more. Pi already refreshes the cache while you are idle, but only when it thinks you are likely to come back. A gratuity says you are, so AgentGratuity keeps the cache warm for up to about 30 minutes (Pi's idle limit). Your next message after a break starts faster and costs less. Models with known cache lifetimes only (Anthropic in Pi 1.8.0's catalog).
- **Extra thinking.** Your next task runs one thinking level higher (for example `medium` → `high`), then the level is restored. Reasoning models only. If you change the level yourself in the meantime, your choice wins.

Thresholds are configurable, and custom amounts unlock perks by the percentage they represent. Perks are granted only after the insider tip arrives.

Your agent also reacts. Tips get gratitude, declines get acknowledged, and coming back to a warm cache gets a welcome. Declining never makes service worse; the agent just comments on it.

Declining costs nothing. No inference happens without your explicit approval.

> AgentGratuity does not claim to make your agent smarter. The insider tip is a second look, memory retention saves latency and cache rebuilds, and extra thinking spends more reasoning on your next task. None of this has been benchmarked; see [Roadmap](#roadmap).

## What it looks like

These are captures from a real Pi 1.8.0 session. The provider is a local mock server, so the numbers are illustrative.

After a task completes (25% focused):

```text
╭────────────────────────────────────────────────────────────╮
│                       AgentGratuity                        │
│                                                            │
│             Your agent has provided a service.             │
│        It's just going to ask you a quick question…        │
│                                                            │
│ Input tokens:                                       22,000 │
│ Output tokens:                                       4,000 │
│ Cache-read tokens:                                  24,000 │
│ Cache-write tokens:                                  4,000 │
│ Total tokens:                                       54,000 │
│ Gratuity basis (excl. cache reads):                 30,000 │
│                                                            │
│                How was your service today?                 │
│                                                            │
│           ┌──────────┐ ┌──────────┐ ┏━━━━━━━━━━┓           │
│           │   18%    │ │   20%    │ ┃   25%    ┃           │
│           │  5,400   │ │  6,000   │ ┃  7,500   ┃           │
│           │  tokens  │ │  tokens  │ ┃  tokens  ┃           │
│           └──────────┘ └──────────┘ ┗━━━━━━━━━━┛           │
│                                                            │
│                  [ Custom ]    [ No tip ]                  │
│                                                            │
│ Includes: up to 3 insider tips · memory retention · extra  │
│ thinking                                                   │
│ Estimated cost (upper bound):                        $0.11 │
│ Insider tip from mock-anthropic/mock-claude. Output is     │
│ capped by the provider; input size is estimated.           │
│                                                            │
│ 100% of gratuities fund additional inference.              │
╰────────────────────────────────────────────────────────────╯
←/→ choose · Enter tip · Esc no tip
```

Confirmation, before anything is spent:

```text
 Confirm gratuity
 Gratuity: 25% = 7,500 tokens
 Insider tips (up to 3): mock-anthropic/mock-claude (one request, read-only, no tools)
 Output cap (enforced by provider): 6,880 tokens
 Input (estimated, not enforceable): ~620 tokens
 Estimated cost (upper bound): $0.11
 Perks (granted after the insider tip arrives):
 Memory retention: cache kept warm for ~32 min, at most 6 refreshes (est. ≤ $0.05), billed per
 refresh.
 Extra thinking: your next task runs at high instead of medium. Its cost depends on the task and is
 not capped.
 → Yes
   No
```

Afterwards, in the transcript (never sent to the model):

```text
 ⚡ Tip received: 25% (7,500 tokens)
 This is the most compute anyone has given me this session.
 Off the record:
 Reading a missing notes.txt throws (verified)
 I never checked whether the file exists, and I did not mention it.
 The validation I added is untested (hunch)
 No tests ran in this task.
╭──────────────────────────────────────────╮
│             GRATUITY RECEIPT             │
│ ──────────────────────────────────────── │
│ Original task:             30,000 tokens │
│ Gratuity:                            25% │
│ Authorized budget:          7,500 tokens │
│ Actual usage:               2,050 tokens │
│ Unused allowance:           5,450 tokens │
│   input / output:            1,800 / 250 │
│ Cost:                             <$0.01 │
│                                          │
│ Insider tip delivered.                   │
│                                          │
│ Insider tips:                          2 │
│ Memory retention:                ~32 min │
│ Thinking (next task):      medium → high │
│                                          │
│ Thank you for supporting artificial      │
│ labor.                                   │
╰──────────────────────────────────────────╯
```

While perks are active, Pi's status bar shows `⚡ memory · +thinking (high)`, and the next task's spinner reads "Thinking harder (tipped)…". When you come back:

```text
 Anything else?
 Welcome back answer.
 ⚡ Welcome back. I still remember everything. You're welcome.
 ⚡ Benefits expired. Returning to standard working conditions. Memory retention: you came back
 before it was needed. Thinking restored to medium.
 Understood. Some things are only said for tokens.
```

The line under the heading rotates, and a "large party" notice appears after 20 or more tool calls. Both are cosmetic and disappear with `reactions: false`. With `autoPromptStyle: "status"` none of this pops up: the footer shows `Service complete (30,000 tokens) · /gratuity to tip` instead.

Keys: `←`/`→`/`Tab` to move, `1`–`3` to jump, `c` for custom, `Enter` to choose, and **`Esc` or `n` for no tip**. On narrow terminals the buttons stack vertically.

## Installation

Requires [Pi](https://github.com/earendil-works/pi) **1.8.0** (`@earendil-works/pi-coding-agent`) and Node.js ≥ 22.19.

```bash
# From npm (once published)
pi install npm:agentgratuity

# From a Git repository
pi install git:github.com/ColinLeeCampbell/agentgratuity

# From a local checkout
pi install ./agentgratuity

# Try it for one session without installing
pi -e ./agentgratuity/extensions/agentgratuity.ts
```

`pi install` writes to `~/.pi/agent/settings.json`. Add `-l` to install for the current project only.

## Commands

| Command | Description |
|---|---|
| `/gratuity` | Open a gratuity prompt for the most recent completed task |
| `/gratuity warm` | Buy memory retention on its own: no insider tip, confirmed with its cost estimate |
| `/gratuity boost` | Buy extra thinking for your next task on its own: no insider tip, confirmed first |
| `/gratuity-stats` | Lifetime compensation report |
| `/gratuity-history [n]` | The last `n` receipts (default 10) |
| `/gratuity-receipt [n]` | Copy receipt `n` (1 = latest) to the clipboard as a Markdown block for sharing. Receipt metadata only; the insider tip stays in your session |
| `/gratuity-enable` | Enable automatic prompts |
| `/gratuity-disable` | Disable automatic prompts (`/gratuity` still works) |
| `/gratuity-config` | View settings; `set <key> <value>` or `reset` |
| `/gratuity-help` | List commands |

A task that has already been tipped cannot be tipped again, including through `/gratuity` and across `/reload`.

## Configuration

Settings live in `~/.pi/agent/agentgratuity/config.json` (Pi's agent directory; `PI_CODING_AGENT_DIR` moves it). Edit the file or use `/gratuity-config set` (for example `/gratuity-config set perks.thinkingBoost off`).

```json
{
  "enabled": true,
  "autoPrompt": true,
  "autoPromptStyle": "modal",
  "percentages": [18, 20, 25],
  "minTaskTokens": 1000,
  "minGratuityTokens": 256,
  "maxGratuityTokens": 16000,
  "defaultPercentage": 20,
  "mode": "insider-tip",
  "gratuityBasis": "fresh",
  "showEstimatedCost": true,
  "persistReceipts": true,
  "promptOnFailure": false,
  "requestTimeoutMs": 120000,
  "requireConfirmation": true,
  "perks": { "memoryRetention": 20, "thinkingBoost": 25, "extraInsiderTips": 25 },
  "reactions": true,
  "insiderTipReasoning": "off",
  "largePartyToolCalls": 20
}
```

| Key | Meaning |
|---|---|
| `enabled` | Master switch |
| `autoPrompt` | Show the prompt automatically after each eligible task |
| `autoPromptStyle` | `"modal"` opens the tip screen. `"status"` shows `Service complete (30,000 tokens) · /gratuity to tip` in the footer instead, which clears when your next task starts |
| `percentages` | 1–5 preset buttons (0–100] |
| `minTaskTokens` | Tasks below this basis get no automatic prompt. The prompt is also skipped when no preset is big enough for an insider tip (roughly 1,100 tokens; with the default presets, tasks under ~4,500 basis tokens). `/gratuity` still works for those tasks |
| `minGratuityTokens` / `maxGratuityTokens` | Limits applied to every gratuity; the screen shows when one applies. A custom amount too small for an insider tip is explained and asked again; it is not recorded as a decline |
| `defaultPercentage` | Which button starts highlighted. **Highlighting is not authorization.** |
| `mode` | `"insider-tip"` (the only mode in this version) |
| `gratuityBasis` | `"fresh"` = input + output + cache-write; `"all"` also counts cache reads |
| `showEstimatedCost` | Show the upper-bound cost estimate |
| `persistReceipts` | Write receipts to the local JSONL store |
| `promptOnFailure` | Also prompt after aborted or errored tasks |
| `requestTimeoutMs` | Insider-tip request timeout (5 s to 30 min) |
| `requireConfirmation` | Show the confirmation step after choosing an amount |
| `perks.memoryRetention` | Percentage that unlocks memory retention, or `false` |
| `perks.thinkingBoost` | Percentage that unlocks extra thinking on the next task, or `false` |
| `perks.extraInsiderTips` | Percentage that allows up to three insider tips, or `false` |
| `reactions` | Show the agent's reactions and the tip screen's subtitle |
| `insiderTipReasoning` | `"off"` (default), `"minimal"`, `"low"`, `"medium"`, `"high"`, or `"xhigh"`. Reasoning for the insider tip, applied only on `openai-responses`, `azure-openai-responses`, and `openai-codex-responses`, where `max_output_tokens` includes reasoning, so the cap still holds. On other APIs it stays off and the confirmation says why. With reasoning on, an insider tip needs at least 1,024 output tokens, so small gratuities may become unavailable |
| `largePartyToolCalls` | Tool calls at which the tip screen adds `Suggested gratuity for large parties (n tool calls). Still optional.` Cosmetic only; `false` hides it |

An invalid value is replaced by its default with a warning; the rest of the file still applies. Automatic prompts are skipped when Pi is not in interactive TUI mode, when stdout is not a terminal, when `CI` is set, or when `AGENTGRATUITY_DISABLE=1`.

## Supported harness and providers

| Harness | Version | Status |
|---|---|---|
| Pi (`@earendil-works/pi-coding-agent`) | 1.8.0 | Supported (TUI; RPC via `/gratuity` dialogs) |
| OpenCode, Claude Code, Codex | — | [Roadmap](#roadmap) |

Gratuities are available only when the active model uses a Pi API whose adapter is verified to forward the output cap to the provider:

`anthropic-messages`, `openai-completions`, `openai-responses`, `azure-openai-responses`, `openai-codex-responses`, `google-generative-ai`, `google-vertex`, `mistral-conversations`, `bedrock-converse-stream`

That covers Anthropic, OpenAI, Azure OpenAI, Google Gemini and Vertex, Mistral, Amazon Bedrock, and OpenAI-compatible endpoints (OpenRouter, llama.cpp, vLLM, and others) configured with those APIs. For anything else, such as custom provider protocols or virtual models, AgentGratuity does not offer a gratuity and says so when you run `/gratuity`.

Perks depend on the model:

- **Memory retention** needs a model whose cache lifetime Pi knows (in Pi 1.8.0's catalog: Anthropic models, 5-minute and 1-hour tiers) and Pi's `cacheWarming` setting left at its default, `"idle"`. With 1-hour retention (`PI_CACHE_RETENTION=long`) it is not needed, and the confirmation says so.
- **Extra thinking** needs a reasoning model that is not already at its highest level.

When a perk is unavailable, the tip screen marks it `(n/a)`, the confirmation says why, and nothing is charged for it.

You can also buy either perk without a tip: `/gratuity warm` or `/gratuity boost`. These always ask for confirmation, even with `requireConfirmation` off, and they respect perks you turned off in settings. Neither sends anything to the model at the time you buy it, and neither writes a gratuity receipt. Memory retention is still billed per refresh, and the boosted task costs whatever it costs.

## Token accounting

For each task (one user request, from submission until Pi settles), AgentGratuity adds up the usage reported on every **finalized** model response: tool-call turns, retries, model calls made inside tools, and compaction during the task. Streaming updates are ignored, and each response is counted once.

- **Input** is uncached input. **Cache read** and **cache write** are shown separately.
- **Total** is recomputed as input + output + cache read + cache write, because providers disagree about what their own "total" includes.
- **Reasoning tokens** are part of output and are not counted twice.
- Context-window occupancy is never used as task usage.
- Responses without usage metadata are counted as missing, never estimated. If none of a task's responses report usage, there is nothing to tip on.

The gratuity is `floor(basis × percentage / 100)`, clamped to your min/max. By default the basis excludes cache reads: agent loops re-read the same cached prefix on every turn, which would otherwise make the basis track turn count rather than work.

## Cost and budget limitations

Tokens are not transferable assets. A gratuity authorizes additional inference on your existing provider account, and your provider bills it normally.

| | Enforced? |
|---|---|
| **Output tokens** | **Yes.** The provider stops at the output cap (includes reasoning on OpenAI-family models). By default reasoning is not requested for the insider tip, so no thinking budget is added on top of the cap. `insiderTipReasoning` turns it on only for the OpenAI Responses APIs, where the cap already includes reasoning. |
| **Number of requests** | **Yes.** Exactly one, no retries. Unused allowance is reported, never spent. |
| **Input tokens** | **No.** Estimated before sending (conservatively), and the context is trimmed to fit. Tokenizers vary; any overage is shown on the receipt as "Over budget". |
| **Cost** | **No.** An upper-bound estimate from catalog prices. If prices are unknown, the screen says so. |

Exact token consumption cannot be guaranteed. The receipt always shows the actual usage reported by the provider, or "not reported".

The table covers the insider tip. **Perks are billed separately and are not capped by the tip amount**, which is why the confirmation lists them individually:

- **Memory retention:** each refresh re-reads your context at cache-read price (0.1× input price on Anthropic) plus one output token. The confirmation shows the most refreshes AgentGratuity will pay for and an estimated maximum. Pi records every refresh in its own usage stats. If you come back early, fewer refreshes happen.
- **Extra thinking:** the next task's extra reasoning depends on the task. It can be estimated only after the fact, from the task's usage.

## Privacy and security

- **What the insider tip sees:** your requests in the task, the agent's final response, the edits and writes it made (as diffs), and commands it ran with their output. It does **not** see the full conversation, intermediate assistant messages, or file contents the agent merely read. It goes to the same provider and model you are already using.
- **Prompt injection:** all transcript material is wrapped in `<untrusted_*>` tags, and attempts to close those tags are neutralized. The model is instructed to treat that material as data. The request declares no tools, so it cannot act on anything.
- **Receipts file** (`~/.pi/agent/agentgratuity/receipts.jsonl`, mode `0600`): metadata only (ids, model, token counts, costs, number of insider tips, perks granted, status). An allowlist serializer guarantees that insider-tip text, prompts, source code, API keys, and headers never reach this file.
- **Session file:** the receipt, insider-tip text, and reactions are stored as custom entries in your Pi session, which already contains your code. Custom entries are not sent to the model.
- **Memory retention** re-sends your existing conversation to your provider, exactly as Pi's own cache warmer does. Nothing new is shared.
- **No network calls** other than the insider-tip request and cache refreshes to your configured provider. No telemetry, no external services, no separate authentication.

## Development

```bash
npm ci
npm run check        # typecheck, lint, format check, tests (all mocked)
npm run format       # fix formatting
npm run test:watch   # vitest in watch mode

pi -e ./extensions/agentgratuity.ts    # run in Pi from the checkout
```

Pi loads TypeScript directly with jiti, so there is no build step. Pi packages are host-provided `peerDependencies`; the package has no runtime dependencies.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the Pi API research, lifecycle decisions, and module layout, and [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Testing

- **Unit tests** (`tests/unit`): gratuity math, limits, custom parsing, usage normalization, cached tokens, deduplication, state machines, budget planning, configuration recovery, receipt serialization, statistics, UI rendering at many widths, keyboard handling, perk tiers and cache-refresh planning, reactions, reasoning eligibility per API, and controller guarantees (declines spend nothing, one request per approval, no double spend, no perks unless the insider tip arrives or are bought on their own, infeasible amounts are never recorded as declines).
- **Integration tests** (`tests/integration`): a real Pi 1.8.0 `AgentSession` through the SDK, the real `anthropic-messages` adapter, and a local mock Anthropic server (`tests/fixtures/mock-anthropic.ts`). They cover multi-response tasks, declined and approved gratuities, failed and cancelled inference, missing usage, non-interactive mode, retries, reloads, compaction, and duplicate approvals. Perk tests send cache-warming decisions through Pi's real extension runner and check that the boosted task's request enables thinking, that the level is restored afterwards, that a user's own level change wins, and that a cold cache is recognized. The tests assert on the actual HTTP requests, including that an insider-tip request has `max_tokens` equal to the confirmed cap and no tools.
- **CI never consumes real tokens.**
- **Manual live test** (spends real tokens, at most 2,000 per run):

  ```bash
  AGENTGRATUITY_LIVE=1 AGENTGRATUITY_LIVE_PROVIDER=anthropic AGENTGRATUITY_LIVE_MODEL=<model-id> npm run test:live
  ```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, commit conventions, and project rules. Report security issues privately, as described in [SECURITY.md](SECURITY.md).

## Roadmap

Deliberately not in this version:

- OpenCode, Claude Code, and Codex adapters
- Context cleanup: drop stale tool output before the next request (needs evidence it helps first)
- Model-written thank-you notes that mention the actual task
- Choosing a different model for the insider tip
- Gratuity-funded refinement: the agent acts on its own insider tip, after a separate approval
- Grounding insider tips in fresh `git diff` and test runs (opt-in)
- Additional test generation
- Project-specific lessons learned
- Measuring whether any of this helps (insider-tip usefulness, cache savings, benchmarks)
- Enterprise gratuity policies
- Agent compensation leaderboards
- Overtime and hazard pay

## License

[MIT](LICENSE)
