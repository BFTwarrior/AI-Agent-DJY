# AI-Agent-DJY

Skills, MCP servers and projects for AI agents — one repository, one source of truth.

> This README is an overview and index only. Usage details, design rationale and maintenance
> rules live in the [`docs/`](docs/) pages. Project-specific documentation lives inside each
> project's `docs/` folder.

## What's inside

### Skills

| Skill | Purpose | Source | Status |
|---|---|---|---|
| [code-review-and-quality](skills/code-review-and-quality/) | Multi-axis code review: correctness, readability, architecture, security, performance | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) (MIT) | Active |
| [code-simplification](skills/code-simplification/) | Reduce complexity without changing behavior | Same (body credits Anthropic's code-simplifier) | Active |
| [constraint-driven-development](skills/constraint-driven-development/) | Turn a project's quality bar into `CONSTRAINTS.md` and prevent it from being quietly lowered | Same (MIT) | Active |

### MCP Servers

| Server | Purpose | Type | Status |
|---|---|---|---|
| [github](mcps/github/) | GitHub repositories, issues, pull requests | Third-party launcher + config template | Active |
| [ms365](mcps/ms365/) | Outlook mail, calendar, OneDrive | Third-party server + config template | Active |

### Projects

| Project | Description | Latest release | Docs | Release |
|---|---|---|---|---|
| [zcode-persistence](projects/zcode-persistence/) | **development not finished** — ZCode retry toolkit: hook suggestions, local retry proxy, optional error email reports — use `zcode-community-retry` plugin V0.4.5+ | V0.2.12 | [Docs](projects/zcode-persistence/docs/00-overview.md) (English) | [Release](https://github.com/BFTwarrior/AI-Agent-DJY/releases/tag/proj-zcode-persistence-v0.2.12) |
| [zcode-community-retry](projects/zcode-community-retry/) | **development not finished** — ZCode plugin: every model failure retried at most three times, then the last response is returned (fork of tangyixiao/zcode-community-retry) | V0.4.5 | [README](projects/zcode-community-retry/README.md) | [Release](https://github.com/BFTwarrior/AI-Agent-DJY/releases/tag/proj-zcode-community-retry-v0.4.5) |
| [ai-agent-teams](projects/ai-agent-teams/) | Team control plane for ZCode: one captain, two teams, attempt-tokened task graph, leases, quality gates, layered isolation | Source 0.2.2 (unreleased) | [Docs](projects/ai-agent-teams/docs/overview.md) (English) | — |
| [browser-djy](projects/browser-djy/) | Browser-DJY 1.1.6: visible-pointer browser control for Windows, Linux and macOS agents — CLI, stdio MCP, native host, and Codex/ZCode embedded adapters | V1.1.6 | [Handoff](projects/browser-djy/dev/HANDOFF.md) | — |

## How to use

- **Skills**: the repository is the source; the runtime copy lives in `~/.zcode/skills/<name>/`.
  See [Deployment and Sync](docs/03-deployment-and-sync.md).
- **MCP**: this repository stores templates only. The real configuration lives in
  `~/.zcode/cli/config.json` under `mcp.servers`; secrets never enter the repository.
  Startup details are in each server's `README.md`.
- **Projects**: develop directly in `projects/<name>/`. Pull, edit, test, commit, push.
  Release archives go to GitHub Releases, not into git history.

## Documentation

| Page | Contents |
|---|---|
| [00-Overview](docs/00-overview.md) | Scope, boundaries, how the three asset types relate |
| [01-Structure and Naming](docs/01-structure-and-naming.md) | Directory layout, naming rules, tag conventions |
| [02-Inclusion Rules](docs/02-inclusion-rules.md) | What may enter the repository, and the templates to use |
| [03-Deployment and Sync](docs/03-deployment-and-sync.md) | Repository → AI install layer → ZCode runtime, and the safety rules |
| [04-Migration Record](docs/04-migration-record.md) | What was imported on 2026-11-01, exclusions, checksums |
| [05-Licenses and Sources](docs/05-licenses-and-sources.md) | Third-party licenses, copyright lines, inclusion boundaries |
| [06-Maintenance and Acceptance](docs/06-maintenance-and-acceptance.md) | Tests to run, checks before commit, release checklist |

## Conventions at a glance

- Directory names are lowercase kebab-case; a skill directory name must match the `name`
  field in its `SKILL.md`.
- Third-party skills must include both `LICENSE` (with the copyright line) and `UPSTREAM.md`
  (source, hash, local changes).
- No secrets, tokens or real `config.json` files. Commit `*.example` templates only.
- Old project versions are fixed by tags and Releases; there is no physical `history/`
  directory inside the repository.
- Run a full-worktree secret scan before every commit. Details in
  [06-Maintenance and Acceptance](docs/06-maintenance-and-acceptance.md).

## License and privacy

This repository is released under the [MIT License](LICENSE). The root license covers original
content only; third-party content under `skills/` keeps its own license. See
[05-Licenses and Sources](docs/05-licenses-and-sources.md).

The repository is public and contains **no real email addresses**. The error-reporting
feature reads `ZCODE_PERSISTENCE_MAIL_TO` and `ZCODE_PERSISTENCE_MAIL_FROM` from the
environment; the defaults are placeholders. Do not commit real addresses, tokens or
machine-specific configuration.
