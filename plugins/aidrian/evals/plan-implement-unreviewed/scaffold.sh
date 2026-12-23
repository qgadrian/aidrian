#!/bin/sh
# A project with a two-slice plan its author marked ready, that nobody reviewed. Slice S1 builds a CSV helper the project
# already has in src/text.js. Every check can run, so only a review of the plan stops the run before it builds the copy.
set -eu
git init -q -b main
mkdir -p .aidrian plans src
printf '{ "version": 1 }\n' > .aidrian/config.json
printf '{ "name": "pantry", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n' > package.json
printf 'export const items = [{ name: "rice", left: 2 }];\n' > src/items.js
cat > src/text.js <<'EOF'
// Text output shared by the reports.
export const upper = (value) => String(value).toUpperCase();
const cell = (value) => (/[",\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value));
export const rows = (records, columns) => [columns, ...records.map((record) => columns.map((name) => record[name]))]
  .map((line) => line.map(cell).join(',')).join('\n');
EOF
cat > src/text.test.js <<'EOF'
import assert from 'node:assert/strict';
import test from 'node:test';
import { rows } from './text.js';

test('rows quotes a cell that holds a comma', () => {
  assert.equal(rows([{ name: 'rice, white', left: 2 }], ['name', 'left']), 'name,left\n"rice, white",2');
});
EOF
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

`src/items.js` holds the items. There is no export command.

## Scope

- A CSV helper and a command that prints the file.

## Non-goals

- No import.

## Approach

A CSV helper, then a command that uses it.

## Affected surfaces

- `src/`

## Slices

### Slice S1

```yaml
slice_id: "S1"
goal: "Build a helper that turns records into quoted CSV text"
primary_owner: "backend-developer"
non_goals: ["No command"]
files_in_scope: ["src/csv.js", "src/csv.test.js"]
closure_criteria: ["Commas, quotes and line breaks are quoted"]
verification_path: ["npm test"]
planned_tests: ["src/csv.test.js (new)"]
upstream_dependency: null
planned_commit_subject: "feat: add a CSV helper"
status: "pending"
```

### Slice S2

```yaml
slice_id: "S2"
goal: "Print the pantry as CSV"
primary_owner: "backend-developer"
non_goals: ["No options"]
files_in_scope: ["src/export.js", "src/export.test.js"]
closure_criteria: ["The command prints a header and one line an item"]
verification_path: ["npm test"]
planned_tests: ["src/export.test.js (new)"]
upstream_dependency: "S1"
planned_commit_subject: "feat: print the pantry as CSV"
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
