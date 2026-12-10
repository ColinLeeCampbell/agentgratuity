# Security Policy

AgentGratuity runs inside your coding agent and can spend tokens on your behalf, so we treat anything that spends without approval, exceeds an approved budget, leaks transcript content, or lets session content steer the insider-tip request (prompt injection) as a security issue.

## Supported versions

Only the latest release gets security fixes.

## Reporting a vulnerability

Report it privately through [GitHub's private vulnerability reporting](https://github.com/ColinLeeCampbell/agentgratuity/security/advisories/new) for this repository.

Please **do not** report security problems in public issues, discussions, or pull requests.

## What to include

- A description of the vulnerability
- Steps to reproduce it (harness version, provider/API, and config if relevant)
- The potential impact, for example tokens spent, data exposed
- Suggested fixes (optional)

You should get an acknowledgement within a few days. This is a single-maintainer project, so fixes are best-effort.
