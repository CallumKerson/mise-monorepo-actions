# mise-monorepo-actions

GitHub Actions for monorepos that use mise tasks.

- hk runs the linters on staged files before each commit, plus a
  conventional commit check on the message. Linter configs live in
  `.config/`.

## Agent skills

### Issue tracker

GitHub Issues on `CallumKerson/mise-monorepo-actions`, via `gh`. See
`docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the root. See
`docs/agents/domain.md`.
