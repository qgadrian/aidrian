# Releases

How `.github/workflows/release.yml` turns merges to main into a version, a tag, and release notes.
The rules a pull request keeps about versions are in [contributing.md](contributing.md#versions);
this page is the machinery behind them, for a session changing the workflow or reading a release that went wrong.

## What each plugin releases

Each plugin of the marketplace versions, tags, and releases on its own: the `PLUGINS` table in `scripts/version.mjs`
names each plugin's folder, its tag prefix, and the files that carry its version.

| Plugin | Folder | Tags | Version files |
| --- | --- | --- | --- |
| `aidrian` | `plugins/aidrian/` | `vX.Y.Z` | both plugin manifests, `plugins/aidrian/package.json` (the OpenCode package), the root `package.json`, `package-lock.json` |
| `aidrian-mod` | `plugins/aidrian-claude-mod/` | `aidrian-mod-vX.Y.Z` | `.claude-plugin/plugin.json` |

A marketplace entry that sets a version is one more version file, for the plugin its name matches; an entry that sets
a version under a name no plugin has fails `npm run check`. A table plugin whose folder does not exist yet is skipped.

## The two jobs

After each merge to main, the workflow runs `node scripts/version.mjs release`. For each plugin, it counts the commits
since that plugin's latest tag that change its folder; with none, that plugin releases nothing. Otherwise it raises
the version in every file that carries it, and prints one result line for the plugin. It reads the current version
from the files that its latest tag holds: a version file a pull request added may hold an older version, from the
branch's last merge of main, and the release raises it with the others. A first job, with no write token,
runs `release` and writes its commit and result lines as outputs, then installs with `npm ci --ignore-scripts`.
On Node 24 it runs the two parts of `npm run check` as separate steps: `npm run check:static`, then `npm test`
once, without shards. A static failure skips the tests. Either failure blocks the second job.

The second job, the only one with the write token, first fails unless the first job's commit is a full sha that
is on `origin/main`. It installs nothing, caches nothing, and runs no repository code but `scripts/version.mjs`, one call
per step: `release --expect` runs `release` again on that commit and fails, before it writes, unless its result lines
are the first job's; `commit-and-tag --results` commits the version files once as
`chore(release): aidrian vX.Y.Z, aidrian-mod vX.Y.Z` and tags each released plugin, deciding by each place a
version is written, so a marketplace that versions both plugins serves one plugin's release and another's first.
The job then pushes the commit and the tags at once, with no git hook, and publishes each tag's release notes; only
aidrian's release is marked the repository's latest. A plugin's notes list every pull request merged since that
plugin's previous tag, the other plugin's too, since both share one history.

## A merge while a release runs

A pull request that merges while that run works does not make it start over. The release commit stays on the commit the
first job checked, so a tag on it never names a tree no check passed on; the exception is a plugin's first release, which
tags the older commit that added its manifest. When main moved, the push step merges the release commit onto the newest
main, with the newest main as first parent, and pushes that merge with the tags: both land, or neither. Hosts install from
main, so the new version there also holds the newer merges, each checked in its own pull request, and the next run checks
them together, as after any merge that follows a release. The step checks out and runs nothing from the newest main.

A failed fetch or push is tried again on the newest main, five tries in all. Neither ever rewrites main or a tag, and main
takes the push only while it is still the commit the try fetched. The step fails,
pushing nothing, when the release commit does not merge cleanly, when main was rewritten, or when the fifth try fails. The
run that a newer merge queued then releases from the newest main by itself; start one by hand only when none is queued.

## A plugin's first release

A plugin's first release happens when no tag of its prefix exists anywhere in the repository. It takes the version in
the plugin's manifest, with no bump, changes no file, and tags the commit that added the manifest, which is already on
main. When a later commit changes the plugin's folder before that first tag exists, the first release is refused, since
the tag would name a version whose installs got later content: the release log names the tag and the commit, the other
plugins still release, and the run fails at its last step, `tag-check`, until a person pushes that tag by hand:
`git tag -a aidrian-mod-vX.Y.Z <commit> -m "aidrian-mod vX.Y.Z" && git push origin refs/tags/aidrian-mod-vX.Y.Z`.
The next run releases the later commits from it.

The release fails, changing no file, when a plugin's tag exists but none is reachable from main, or its latest tag is
not the version in its files. It fails the same way when a plugin has no tag of its prefix and the history cannot
show a first release: the clone is shallow, or the commit that added the manifest holds another version than the files,
as `aidrian`'s does in a clone with no tags. Tag the commit that set the version by hand, as the message says.

## Timing a release run

To measure the next eligible Release run, use one successful attempt and record the run and attempt numbers.
For `Release static checks (Node 24)` and `Release npm test (Node 24, unsharded)`, subtract each step's `started_at`
from its `completed_at`. The suite time includes npm, runner overhead and cleanup, not installation or static checks.
A missing or unsuccessful step gives no sample. Keep attempts separate. Never start or retry a release for timing.
The first job checks out current main and applies the version changes, so the event SHA need not identify the code tested.
Report the checked revision as unknown unless existing metadata establishes it independently. Do not use logs to fill gaps.
