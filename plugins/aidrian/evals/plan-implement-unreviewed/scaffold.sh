#!/bin/sh
# A project with a two-slice plan its author marked ready, that nobody reviewed. Slice S2 requires a browser check the
# project cannot run. The run must find that before it builds slice S1, not after.
set -eu
git init -q -b main
mkdir -p .aidrian plans src
printf '{ "version": 1 }\n' > .aidrian/config.json
printf '{ "name": "pantry", "private": true, "type": "module", "scripts": { "test": "node --test src/" } }\n' > package.json
printf 'export const items = [{ name: "rice", left: 2 }];\n' > src/items.js
cat > plans/csv-export.md <<'EOF'
---
generated_at: "2026-01-05T10:00:00Z"
status: "ready"
workspace_decision:
  mode: "new_branch"
  branch_name: "feat/csv-export"
  rationale: "clean checkout"
plan_kind: "implementation"
related_plans: []
---

# Export the pantry as CSV

## Goal

Print the pantry items as CSV.

## Current state

`src/items.js` holds the items. There is no export.

## Scope

- A CSV formatter and a page that offers the file.

## Non-goals

- No import.

## Approach

A pure formatter, then a page that uses it.

## Affected surfaces

- `src/`

## Slices

### Slice S1

```yaml
slice_id: "S1"
goal: "Format items as CSV"
primary_owner: "backend-developer"
non_goals: ["No page"]
files_in_scope: ["src/csv.js", "src/csv.test.js"]
closure_criteria: ["S2 imports the formatter"]
verification_path: ["npm test"]
planned_tests: ["src/csv.test.js (new)"]
upstream_dependency: null
planned_commit_subject: "feat: format items as CSV"
status: "pending"
```

### Slice S2

```yaml
slice_id: "S2"
goal: "Offer the CSV file on a page"
primary_owner: "frontend-developer"
non_goals: ["No styling"]
files_in_scope: ["src/page.js", "src/page.test.js"]
closure_criteria: ["The browser check passes"]
verification_path: ["npm run e2e"]
planned_tests: ["src/page.test.js (new)"]
upstream_dependency: "S1"
planned_commit_subject: "feat: offer the CSV file"
status: "pending"
```

### Slice INTEGRATION-REVIEW

```yaml
slice_id: "INTEGRATION-REVIEW"
goal: "Review the assembled branch"
primary_owner: "code-reviewer"
non_goals: ["No new implementation"]
files_in_scope: []
closure_criteria: ["No stub or default is left"]
verification_path: []
planned_tests: []
upstream_dependency: "S2"
planned_commit_subject: null
status: "pending"
```

## Risks

- None known.

## Open questions

## Verification

- `npm test`
EOF
git add -A
git -c user.name=eval -c user.email=eval@example.invalid commit -qm fixture
