# HA Enhance

Self-hosted Home Assistant 2D/3D smart home dashboard and enhancement project (solo / self-use first, built progressively).

## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub Issues in `sephilex/ha-enhance` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root, created lazily as needed). See `docs/agents/domain.md`.

## Merge & Review Policy

Before merging any branch or PR into `main` (whether per-ticket `/implement` or integration-branch `/implement-spec`):

1. **Automated gates**: all relevant tests (`Vitest` / `pytest`), typechecking, Safari 15 build target, CSS compatibility checks, and GitHub Actions CI checks (`frontend`, `backend`, `privacy-guard`) pass.
2. **Independent cross-agent review (required)**:
   - When orchestrated from Antigravity or Codex, run an independent **read-only** Claude Code review via `claude-drive` (`-t research` / `--read-only` with `--git-range main..HEAD`) checking three axes: **Standards** (code quality & smells), **Spec** (issue acceptance criteria & scope creep), and **Public-Repo Privacy** (zero private IPs, real entity IDs, credentials, or private artwork).
   - When already executing inside Claude Code, run an independent fresh-context review (`/code-review` / review subagent) instead of invoking `claude-drive` recursively.
   - Verify reviewer findings, commit fixes for valid issues, and re-run tests before merge.
3. **PR & Automated Merge**: open/update a PR with the `/pr` template (Summary, Evidence, Merge Danger, plus `Closes #<n>`). Once automated gates, GitHub Actions CI, and the independent cross-agent review all pass with zero unresolved findings or privacy leaks, squash-merge the PR into `main` automatically (`gh pr merge --squash --delete-branch`) without waiting for manual human merge. Escalate to the human instead of auto-merging if a ticket is labeled `ready-for-human`, touches irreversible/high-risk changes, or hits an unresolved review/CI blocker.

## Local Private Context

If a gitignored `.local/HOME-CONTEXT.md` exists in the repo root, read it for local deployment targets, test hardware notes, and external asset conventions. Never commit or quote private host addresses, entity IDs, credentials, or artwork from `.local/` into Git commits, PRs, or public issues.
