# Changelog

## [0.1.0] - 2026-12-07

### Added

- Native Pi extension (`@earendil-works/pi-coding-agent` 1.8.0) with a point-of-sale tipping screen after each completed user task.
- Per-task token accounting from finalized assistant messages, nested tool usage, and compaction, with deduplication and provider usage normalization.
- Insider tips: each gratuity buys one bounded, read-only request in which the agent says what it noticed but didn't mention, with provider-enforced output caps, timeout, and cancellation.
- Perk tiers: memory retention (prompt-cache warming via Pi's `cache_warming_decision`) at 20%, and extra thinking on the next task plus up to three insider tips at 25%. Thresholds are configurable.
- Canned reactions from the agent: to tips, declines, streaks, returning to a warm or cold cache, and perks expiring.
- Gratuity receipts in the session transcript and a local JSONL store (metadata only).
- Commands: `/gratuity`, `/gratuity-stats`, `/gratuity-history`, `/gratuity-enable`, `/gratuity-disable`, `/gratuity-config`, `/gratuity-help`.
