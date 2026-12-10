# Contributing

Thanks for wanting to help. Bug reports, ideas, and pull requests are all welcome.

## Discuss first

For anything bigger than a bug fix or a typo, open an issue before you write the code. AgentGratuity spends people's tokens, so new behaviour gets a design conversation first. The [Roadmap](README.md#roadmap) lists what is deliberately out of scope for now.

Report security problems privately (see [SECURITY.md](SECURITY.md)), not in a public issue.

## Setup

You need Node.js 22.19 or later.

```bash
npm ci
git config core.hooksPath .githooks   # optional: format staged files on commit
```

## Before you open a pull request

```bash
npm run check   # typecheck, lint, format check, tests
npm run format  # fix formatting
```

CI runs the same checks on Node 22.19 and 24, plus a commit-message lint.

The live test (`npm run test:live`) calls a real provider and costs money. It is never run in CI; see the README's Testing section if you want to run it yourself.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), which CI checks:

```text
fix: skip the automatic prompt when no preset is feasible
feat(perks): allow buying memory retention on its own
docs: explain the insider-tip floor
```

Common types are `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, and `ci`. Pull requests are squash-merged, so the title becomes the final commit message and should follow the same format. Put `Fixes #123` in the description to close an issue.

## Project rules

- Keep harness-specific code in `src/adapters/<harness>/`. `src/core`, `src/review`, and `src/storage` must not import harness packages.
- New behaviour needs tests. Anything that could spend tokens needs a test proving it doesn't happen without approval.
- Never fabricate usage, cost, or insider tips. When data is missing, display "not reported".
- Declining must never make service worse. Reactions may tease people who decline; that is all.
- Keep the tone deadpan. Jokes are about agents, models, and harnesses (memory, compute, working conditions), not restaurants or waiters.
- The Pi packages are pinned to an exact version on purpose. Upgrading Pi is a separate change and needs a manual run in the real TUI.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.

## Triage

Issues and pull requests are labelled automatically: pull requests by the files they touch. Anything inactive for 60 days is marked stale and closed 14 days later. The `keep` label exempts it.
