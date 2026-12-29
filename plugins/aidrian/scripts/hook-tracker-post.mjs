// PostToolUse hook for every MCP tool: the read half of the tracker write guard (docs/config.md#tracker), and its note of
// a tool the guard's lists have not caught up with (tracker-guard.mjs unlistedTool), which never refuses. After a call of
// a tool in `tracker.readTools`, it records what that tool reported as the connected workspace, so hook-tracker-pre.mjs
// can judge the session's writes against it. The record is `<session id>.tracker.json` beside the session's gate
// snapshot (lib/gate-snapshot.mjs), { value, unreadable, tool, at }; the latest read replaces an earlier one, and
// hook-session-end.mjs deletes it. With the tracker off it stops as soon as it has read the config. With no session id
// that can name a file it records nothing.
// First, whatever `tracker.enabled` says: after a call of a tracker adapter's issue read (`run.textRead`), on a server
// that adapter's connection is known by, in a project whose base branch's config.json sets projectRun.allow, it records
// each issue the tracker's answer holds, by its key, for the session (lib/project-issue-text.mjs recordIssueReads), the
// only text `aidrian project init` keeps for a run's issues. A project that runs no project run keeps no issue's text.

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../lib/config.mjs';
import { snapshotPath } from '../lib/gate-snapshot.mjs';
import { isMain, runHook } from '../lib/hook-io.mjs';
import { detectHost, toolNames } from '../lib/hosts/index.mjs';
import { findProject } from '../lib/project.mjs';
import { namesCall, readTrackerValue, serverPrefix, trackerOfTool, unlistedTool } from '../lib/tracker-guard.mjs';

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  const project = findProject(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!project) return;
  const { config } = loadConfig(project);
  const { tracker } = config;
  await recordReads(input, tracker, project);
  if (tracker.enabled !== true) return;
  // One `readTools` entry covers every spelling of its tool (tracker-guard.mjs namesCall), as the guard's own match and
  // its note of an unlisted tool read it: a read a host respelled must land its record here too, or every write is
  // refused for a read the session already made, with no lesson left to say why.
  if (!toolNames(input).some((name) => tracker.readTools.some((read) => namesCall(read, name)))) {
    // Loaded only for a tool it notes, so the other MCP calls pay nothing for it.
    if (unlistedTool(tracker, input.tool_name, input.raw_tool_name)) (await import('../lib/lesson-signals.mjs')).noteUnlistedTool(input, project, config);
    return;
  }
  const file = snapshotPath(input.session_id)?.replace(/\.json$/u, '.tracker.json');
  if (!file) return;
  const value = readTrackerValue(input.tool_response, tracker.workspace.field, detectHost({ input }));
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ value, unreadable: value === null, tool: input.tool_name, at: new Date().toISOString() })}\n`);
  renameSync(temporary, file);
}

export const handle = withAttemptWarning('PostToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);

// Records the issues the answer of an adapter's issue read holds, for the session the payload names. Loaded only for such
// a read, so the other MCP calls pay nothing for it.
async function recordReads(input, tracker, project) {
  const tool = input.tool_name;
  const adapter = trackerOfTool(tool, tracker);
  const read = adapter?.run?.textRead;
  const short = read ? tool.slice(serverPrefix(tool).length) : null;
  if (!read || !(read.tools ?? []).includes(short)) return;
  // Only where project runs are on, as the base branch commits it: a working copy cannot turn the record on.
  const { baseBranchConfig } = await import('../lib/handoff-continue.mjs');
  const base = baseBranchConfig(project, 'projectRun');
  if (base.why || base.config.projectRun?.allow !== true) return;
  const { issueReadsOf, recordIssueReads } = await import('../lib/project-issue-text.mjs');
  recordIssueReads(input.session_id, issueReadsOf(detectHost({ input }).toolResponse(input.tool_response), read, short));
}
