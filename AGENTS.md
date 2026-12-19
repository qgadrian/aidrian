# aidrian harness

This repository ships the `aidrian` plugin for Claude Code, Codex, and [OpenCode](docs/providers/opencode.md#limits),
where root Stop checks run but tool guards remain disabled, and runs that plugin on itself.

Optimise for the people and AI sessions in projects that install aidrian: sessions that finish work correctly
with little babysitting, and rules a project can adopt without friction.

Project rules live in knowledge buckets, indexed in `.aidrian/knowledge/`.
Load them with the `knowledge` skill before you plan, edit, or review.
[docs/working-agreement.md](docs/working-agreement.md) holds the rules every change keeps.

On every host, end agent commits with these four trailers, one per line:

```
Agent-Tool: <host name>
Agent-Tool-Version: <host version>
Agent-Provider: <provider ID>
Agent-Model: <model ID>
```

End pull request bodies with `Authored-with: <host name> <host version> — <provider ID>/<model ID>`.
Use the current session's metadata. Write `unknown` for any missing value.
