# Changelog

## [Unreleased]

### Added

- `insiderTipReasoning` (default `"off"`): opt-in reasoning for the insider tip on the OpenAI Responses APIs, where the output cap already includes reasoning tokens. Other APIs keep reasoning off, and the confirmation says why. ([#5](https://github.com/ColinLeeCampbell/agentgratuity/issues/5))
- `autoPromptStyle: "status"`: instead of the tip screen, a footer hint (`Service complete (30,000 tokens) · /gratuity to tip`) that never blocks. ([#4](https://github.com/ColinLeeCampbell/agentgratuity/issues/4))
- `/gratuity-receipt [n]` copies a receipt to the clipboard as a Markdown block, without the insider-tip text. ([#7](https://github.com/ColinLeeCampbell/agentgratuity/issues/7))
- The tip screen gets a deadpan subtitle and, for tasks with many tool calls, a cosmetic "large party" notice (`largePartyToolCalls`, default 20). Neither changes amounts or the default choice. Both are hidden when `reactions` is off. ([#7](https://github.com/ColinLeeCampbell/agentgratuity/issues/7))
- `/gratuity warm` and `/gratuity boost` buy memory retention or extra thinking on their own, without an insider tip, always after confirmation. ([#6](https://github.com/ColinLeeCampbell/agentgratuity/issues/6))

### Fixed

- The automatic prompt no longer opens when every preset is too small to fund an insider tip. `/gratuity` still opens for those tasks. ([#1](https://github.com/ColinLeeCampbell/agentgratuity/issues/1))
- Request planning now counts the fixed per-request overhead, so the input estimate and output cap match the budget the context was trimmed to. ([#2](https://github.com/ColinLeeCampbell/agentgratuity/issues/2))
- A custom amount too small for an insider tip is now explained and asked again, instead of being recorded as a decline that reset your tip streak. Running out of attempts records nothing. ([#3](https://github.com/ColinLeeCampbell/agentgratuity/issues/3))

## [0.1.0] - 2026-12-07

### Added

- Native Pi extension (`@earendil-works/pi-coding-agent` 1.8.0) with a point-of-sale tipping screen after each completed user task.
- Per-task token accounting from finalized assistant messages, nested tool usage, and compaction, with deduplication and provider usage normalization.
- Insider tips: each gratuity buys one bounded, read-only request in which the agent says what it noticed but didn't mention, with provider-enforced output caps, timeout, and cancellation.
- Perk tiers: memory retention (prompt-cache warming via Pi's `cache_warming_decision`) at 20%, and extra thinking on the next task plus up to three insider tips at 25%. Thresholds are configurable.
- Canned reactions from the agent: to tips, declines, streaks, returning to a warm or cold cache, and perks expiring.
- Gratuity receipts in the session transcript and a local JSONL store (metadata only).
- Commands: `/gratuity`, `/gratuity-stats`, `/gratuity-history`, `/gratuity-enable`, `/gratuity-disable`, `/gratuity-config`, `/gratuity-help`.
