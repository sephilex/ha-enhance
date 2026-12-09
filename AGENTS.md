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
3. **PR & Automated Merge**: open/update a PR with the `/pr` template (Summary, Evidence, Merge Danger, plus `Closes #<n>` when the PR has a linked issue). Squash-merge automatically (`gh pr merge --squash --delete-branch --match-head-commit <reviewed_sha>`) only when **all** of the following hold:
   - Every required check passes on the exact head commit being merged (`gh pr checks --required --watch --fail-fast`; `frontend`, `backend`, `privacy-guard`).
   - The independent cross-agent review covered that same head commit. Any commit added after the review must be re-reviewed (review `<reviewed_sha>..HEAD`) before merging.
   - Zero unresolved findings: every must-fix is fixed; every suggestion is either fixed or recorded as a follow-up issue and listed in the PR.
   - The change is not high-risk (see below) and no linked issue is labeled `ready-for-human`.

   **High-risk changes always need human approval** instead of auto-merge: `.github/**`, `AGENTS.md` / `CLAUDE.md` / `docs/agents/**` (including this policy), the privacy guard; authentication, signing, or path-traversal protection code; Schema major-version changes or data migrations; file deletions or history rewrites; major dependency upgrades; and any permission or secret changes.

## Local Private Context

If a gitignored `.local/HOME-CONTEXT.md` exists in the repo root, read it for local deployment targets, test hardware notes, and external asset conventions. Never commit or quote private host addresses, entity IDs, credentials, or artwork from `.local/` into Git commits, PRs, or public issues.
