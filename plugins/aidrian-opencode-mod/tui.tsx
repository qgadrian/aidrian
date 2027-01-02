import { Plugin } from "@opencode/plugin/tui"
import { RGBA } from "@opentui/core"
import { createEffect, createMemo, createRoot, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { knowledgeDocs } from "./knowledge.mjs"
import { manualHandoff } from "./manual-handoff.mjs"
import { handoffEstimate } from "./handoff-estimate.mjs"
import { handoffFollow, routeWatch } from "./handoff-follow.mjs"
import { localTarget, memberIds, readSnapshot, snapshotRefresh } from "./snapshot.mjs"
import { agentEntries, elapsedLabel, familyEntries, familySpends, profileLabel, runStart, snapshotLines, spendLabel } from "./rows.mjs"
import { agentAnimation, agentStatus } from "./agent-status.mjs"
import { agentModel, cacheClockLabel, cacheReadKey, contextBreakdown, contextBuckets, contextReader, contextRequestKey, contextUsage, knowledgeReader, meter, meterTones, meterVisible, promptCache, sessionTokenLabel, tokenLabel } from "./meter.mjs"
import { codexEnabled, countdown, limitRefresh, providerGroups, readingLabel, sessionUsage, subscriptions, usageThresholds, windowLabel } from "./subscriptions.mjs"
import { resolveProviderOptions, settings } from "./settings.mjs"
import { load } from "./load.mjs"
import { cacheTone } from "../aidrian-claude-mod/lib/cache-clock.mjs"

const panelName = "aidrian.cockpit"

export default Plugin.define({
  id: panelName,
  setup(context) {
    const sessions = context.data.session
    const menu = settings(context)
    const manual = context.options.manualHandoff ? [manualHandoff(context)] : []
    const prefs = createMemo(menu.current)
    const providersEnabled = createMemo(() => prefs().providers)
    const [visible, setVisible] = createSignal(true)
    const [revision, refresh] = createSignal(0)
    const [account, updateAccount] = context.storage.store("account-limits", { initial: { codex: null as boolean | null } })
    const [now, setNow] = createSignal(Date.now())
    const clock = setInterval(() => setNow(Date.now()), 5000)
    const providerOptions = () => resolveProviderOptions(context.options, providersEnabled(), account.codex)
    // One transcript reader for every clock, so the views of one reply share its read and each session's path. It loads
    // at the first Claude reply a clock measures, and a reader that cannot load names that as the failed read.
    type Lifetime = { key: string, ttl?: number, failure?: string }
    // A Claude reply whose live copy names no transcript row, as a text-only one does, is read back from the server
    // through the client's `session.message.get`, whose stored copy names it.
    let transcripts: Promise<{ lifetime(key: string, generation: number, session: string): Promise<Lifetime> }> | undefined
    const storedReply = async (sessionID: string, messageID: string) => {
      const value = await context.client.session.message.get({ sessionID, messageID })
      return value?.content ? value : value?.data
    }
    const lifetime = (key: string, generation: number, session: string): Promise<Lifetime> => {
      transcripts ??= load("./claude-transcript.mjs").then(reader =>
        reader.claudeTranscripts({ dirs: () => reader.claudeConfigDirs(context.options.claudeConfigDirs), storedReply }))
      return transcripts.then(reader => reader.lifetime(key, generation, session), () => {
        transcripts = undefined
        return { key, failure: "transcript reader unavailable" }
      })
    }
    function accent(value: RGBA) {
      // Bright feedback colours can disappear against a light sidebar.
      if (context.themeMode !== "light") return value
      const ink = context.theme.text.base
      return RGBA.fromValues(
        value.r * 0.55 + ink.r * 0.45,
        value.g * 0.55 + ink.g * 0.45,
        value.b * 0.55 + ink.b * 0.45,
      )
    }
    // The clock shares a row with the reading it belongs to, so `prefix` joins it to that text.
    // On its own it names itself instead.
    // A Claude reply's lifetime is read from its transcript once the reply is measured, and again only for the next
    // reply or an explicit refresh: the key names the reply, so the five-second clock never reads a file.
    function CacheClock(props: { id: string, prefix?: string }) {
      const messages = () => sessions.message.list(props.id)
      const key = createMemo(() => cacheReadKey(messages(), sessions.get(props.id)))
      const [reading, setReading] = createSignal<Lifetime>()
      const reader = contextReader(
        (value: Lifetime) => setReading(() => value),
        (sessionID: string, replyKey: string, generation: number) => lifetime(replyKey, generation, sessionID),
      )
      createEffect(() => reader.update(props.id, key(), revision()))
      onCleanup(reader.dispose)
      const cache = createMemo(() => promptCache(
        messages(), sessions.get(props.id), context.options.cacheTtlSeconds, now(), reading(),
      ))
      const color = () => {
        const value = cache()
        const theme = context.theme.text
        if (!value?.ttl) return theme.muted
        const tone = cacheTone(value.left, value.ttl)
        if (tone === "cold") return accent(theme.feedback.info.base)
        if (tone === "warm") return accent(context.theme.syntax.keyword)
        return accent(theme.feedback[tone].base)
      }
      return <text fg={color()}>{`${props.prefix ?? "Cache · "}${cacheClockLabel(cache())}`}</text>
    }
    // Utilization owns the colour; provider freshness is stated by the separate age label.
    function Gauge(props: { percent: number, thresholds?: number[] }) {
      const bar = createMemo(() => meter(props.percent, props.thresholds))
      const tones = createMemo(() => meterTones(bar().level))
      const shade = (tone: string) => {
        const { base, feedback, muted } = context.theme.text
        if (tone === "muted") return muted
        if (tone === "base") return base
        if (tone !== "orange") return accent(feedback[tone].base)
        const a = feedback.warning.base
        const b = feedback.error.base
        const orange = RGBA.fromValues((a.r + b.r) / 2, (a.g + b.g) / 2, (a.b + b.b) / 2)
        return accent(orange)
      }
      return (
        <text fg={shade(tones().label)}>
          <span style={{ fg: shade(tones().filled) }}>{bar().filled}</span>
          <span style={{ fg: shade(tones().empty) }}>{bar().empty}</span>{` ${bar().label}`}
        </text>
      )
    }
    function MeterRow(props: { label: string, percent: number, width: number }) {
      return (
        <box flexDirection="row">
          <text fg={context.theme.text.base}>{`${props.label.padEnd(props.width)} `}</text>
          <Gauge percent={props.percent} />
        </box>
      )
    }
    function ContextMeter(props: { id: string, detail?: boolean }) {
      const session = () => sessions.get(props.id)
      const cost = () => sessions.cost(props.id)
      const children = () => session()?.parentID ? 0 : cost() - (session()?.cost ?? cost())
      const sessionTokens = createMemo(() => sessionTokenLabel(session()))
      const usage = createMemo(() => contextUsage(
        sessions.message.list(props.id), context.data.location.model.list(session()?.location), session()?.revert?.messageID,
      ))
      const [reading, setReading] = createSignal<Parameters<typeof contextBreakdown>[0]>()
      // Only the server can say what fills the context, so the breakdown is read once a reply has
      // been measured and again whenever that measurement moves. A server without the experimental
      // reading, or one that refuses it, leaves the plain Context rows in place. The reading counts
      // every stored turn and applies no revert boundary, so a staged revert withdraws it: the
      // gauge steps back to the reply before the boundary and the rows cannot follow.
      const key = createMemo(() => contextRequestKey(usage(), {
        enabled: prefs().contextDetail, reverted: Boolean(session()?.revert),
      }))
      const read = context.client.experimental?.session?.contextRaw
      const reader = contextReader(
        (info: Parameters<typeof contextBreakdown>[0]) => setReading(() => info),
        read && ((sessionID: string) => read({ sessionID, includePrompt: "false" })),
      )
      createEffect(() => reader.update(props.id, key(), revision()))
      onCleanup(reader.dispose)
      // The project's own knowledge docs, so the reads this harness asked for are counted apart from
      // the rest. One owner again: a directory's answer that arrives after the view moved is dropped,
      // and the reader hands the view only the index of the directory that is current. The setter goes
      // to the reader as it is, so every index the reader shows, an empty one included, is the view's.
      type Index = { root?: string, docs: string[], unavailable?: boolean, directory?: string }
      const [index, setIndex] = createSignal<Index>({ docs: [] })
      const directory = createMemo(() => prefs().contextDetail ? session()?.location?.directory : undefined)
      const binary = context.options.binary
      const docsReader = knowledgeReader(
        setIndex,
        binary && ((dir: string) => knowledgeDocs(binary, dir, revision())),
      )
      createEffect(() => docsReader.update(directory(), revision()))
      onCleanup(docsReader.dispose)
      const rows = createMemo(() => contextBreakdown(reading(), index()) ?? [])
      const buckets = createMemo(() => props.detail ? contextBuckets(reading(), index()) : [])
      const names = createMemo(() => Math.max(...buckets().map(row => row.label.length), 0))
      const width = createMemo(() => Math.max(...rows().map(row => row.label.length), "Context".length))
      // A share of the context needs no window, so the rows survive an unknown capacity. Only the
      // Context gauge itself goes, as it does without the rows, and the heading names the section.
      const total = createMemo(() => rows().length ? usage()?.percent : undefined)
      return (
        <Show when={meterVisible(usage(), sessionTokens(), cost())}>
          <box flexDirection="column">
            <Show when={total() !== undefined} fallback={<text fg={context.theme.text.base}><b>Context</b></text>}>
              <MeterRow label="Context" percent={total()!} width={width()} />
            </Show>
            <For each={rows()}>{row => <MeterRow label={row.label} percent={row.percent} width={width()} />}</For>
            <Show when={rows().length && index().unavailable && !props.detail}>
              <text fg={context.theme.text.muted}>Project knowledge unread · counted in Work</text>
            </Show>
            <Show when={usage()}>{value => <>
              <Show when={value().percent !== undefined && !rows().length}><Gauge percent={value().percent!} /></Show>
              <text fg={context.theme.text.muted}>{tokenLabel(value())}</text>
              <Show when={value().cached !== undefined} fallback={<CacheClock id={props.id} />}>
                <box flexDirection="row" flexWrap="wrap">
                  <text fg={context.theme.text.muted}>{value().cold ? "Cold start · 0% cached" : `${value().cached}% cached`}</text>
                  <CacheClock id={props.id} prefix=" · " />
                </box>
              </Show>
            </>}</Show>
            <Show when={sessionTokens()}>{label => <text fg={context.theme.text.muted}>{label()}</text>}</Show>
            <Show when={cost() > 0}><text fg={context.theme.text.muted}>{`$${cost().toFixed(2)} spent`}</text></Show>
            <Show when={children() > 0}><text fg={context.theme.text.muted}>{`$${children().toFixed(2)} subagents`}</text></Show>
            <Show when={buckets().length}>
              <box flexDirection="column" marginTop={1}>
                <text fg={context.theme.text.base}><b>Context sources · recorded estimate</b></text>
                <Show when={index().unavailable}>
                  <text fg={context.theme.text.muted}>Project knowledge unread · counted as file reads</text>
                </Show>
                <For each={buckets()}>{row => (
                  <box flexDirection="row">
                    <text fg={context.theme.text.base}>{`${row.label.padEnd(names())} `}</text>
                    <text fg={context.theme.text.muted}>{row.text}</text>
                  </box>
                )}</For>
              </box>
            </Show>
          </box>
        </Show>
      )
    }
    function Subscriptions(props: { id: string }) {
      const usage = createMemo(() => sessionUsage(sessions, props.id, providerOptions(), prefs().family))
      const requested = new Set<string>()
      createEffect(() => {
        if (!prefs().family) return
        const root = sessions.root(props.id)
        for (const id of sessions.family(root)) {
          if (id === props.id || requested.has(id) || sessions.message.list(id).length) continue
          requested.add(id)
          void sessions.message.sync(id).catch(() => requested.delete(id))
        }
      })
      const providers = createMemo(() => usage().map(row => row.id), undefined, {
        equals: (a, b) => a?.length === b.length && b.every((id, i) => id === a[i]),
      })
      const [groups, setGroups] = createSignal<Awaited<ReturnType<typeof subscriptions>>>([])
      const [loaded, setLoaded] = createSignal(false)
      const limits = limitRefresh((next: ReturnType<typeof groups>, ready: boolean) => {
        setGroups(next)
        setLoaded(ready)
      }, async (location: typeof context.location, signal: AbortSignal) =>
        (await context.client.experimental.usage.limits({ location }, { signal })).data?.go)
      onCleanup(limits.dispose)
      createEffect(() => {
        limits.update(providerOptions(), revision(), sessions.get(props.id)?.location, providers())
      })
      const visibleGroups = createMemo(() => providerGroups({
        usage: usage(), groups: groups(), options: providerOptions(),
        providers: context.data.location.provider.list(sessions.get(props.id)?.location),
        showEmpty: prefs().showEmpty, loaded: loaded(), now: now(),
      }))
      return (
        <Show when={visibleGroups().length}>
          <box flexDirection="column">
            <text fg={context.theme.text.base}><b>{prefs().family ? "Provider usage · family" : "Provider usage"}</b></text>
            <For each={visibleGroups()}>{(group, index) => (
              // One blank line between providers, so two accounts never read as one block.
              <box flexDirection="column" marginTop={index() ? 1 : 0}>
                <text fg={context.theme.text.base}>{group.name}</text>
                <Show when={group.usage}><text fg={context.theme.text.muted}>{group.usage}</text></Show>
                <Show when={group.unavailable}><text fg={context.theme.text.muted}>No account limit reading</text></Show>
                <Show when={group.problem}>{problem => <text fg={context.theme.text.muted}>{problem()}</text>}</Show>
                <Show when={group.legacy}>{legacy => <text fg={context.theme.text.muted}>{legacy()}</text>}</Show>
                <Show when={group.noPlan}>{noPlan => <text fg={context.theme.text.muted}>{noPlan()}</text>}</Show>
                <For each={group.limits}>{item => (
                  <box flexDirection="row" flexWrap="wrap">
                    <text fg={group.stale ? context.theme.text.muted : context.theme.text.base}>{`${windowLabel(item.kind)} `}</text>
                    <Gauge percent={item.percent} thresholds={usageThresholds} />
                    <text fg={context.theme.text.muted}>{` ↻${countdown(item.resetsAt - now())}`}</text>
                  </box>
                )}</For>
                <Show when={group.age}>{age => <text fg={context.theme.text.muted}>{readingLabel(age(), group.stale)}</text>}</Show>
              </box>
            )}</For>
          </box>
        </Show>
      )
    }
    function AgentRow(props: { id: string, state: string, frame: number, spend?: number }) {
      const session = () => sessions.get(props.id)
      const messages = () => sessions.message.list(props.id)
      const model = createMemo(() => agentModel(messages(), session()))
      const percent = createMemo(() => contextUsage(
        messages(), context.data.location.model.list(session()?.location), session()?.revert?.messageID,
      )?.percent)
      // Idle history stays cache-only; a mounted row can become active again.
      createEffect(() => {
        if (props.state === "idle") return
        if (!messages().length) void sessions.message.sync(props.id).catch(() => {})
      })
      const state = () => agentStatus(props.state, props.frame)
      const shade = () => state().tone === "muted"
        ? context.theme.text.muted
        : accent(context.theme.text.feedback[state().tone].base)
      // How long this row has been working, from the ask it is working on. An idle row is not working, and a row whose
      // messages carry no start shows none: a duration counted from when this sidebar first looked would read as the
      // work's age and not be it. The clock ticks every five seconds, as the rest of the sidebar's ages do.
      // A prompt waiting to be delivered sits in the same cache as the messages, so the ids of the queued ones are read
      // and left out. A host that cannot answer for them leaves the duration to the messages alone, as before.
      const queued = () => {
        try {
          return new Set((sessions.pending?.list?.(props.id) ?? []).map((entry: { id?: string }) => entry?.id).filter(Boolean))
        } catch {
          return new Set<string>()
        }
      }
      const elapsed = createMemo(() => props.state === "idle" ? null : elapsedLabel(runStart(messages(), queued()), now()))
      // What this agent has spent with everything it dispatched, as the list worked it out. Absent rather than zero when
      // the host prices nothing that ran, and absent entirely while the setting is off.
      const spend = createMemo(() => spendLabel(props.spend))
      // The glyph and what the agent is on the first line, what it is doing on the second, with the duration it has been
      // doing it for. The title is what a reader looks for, so it takes the width the state word used to.
      return <box flexDirection="column">
        <text fg={shade()}>{`${state().glyph} ${state().reason ? `${state().reason} · ` : ""}${session()?.title || "Agent"}`}</text>
        <box flexDirection="row" flexWrap="wrap">
          <text fg={shade()}>{state().word}</text>
          <Show when={elapsed()}>{label => <text fg={context.theme.text.muted}>{` · ${label()}`}</text>}</Show>
        </box>
        <Show when={model()}>{ref => (
          <text fg={context.theme.text.muted}>{`${ref().providerID}/${ref().id} · ${ref().variant ?? "effort unknown"}`}</text>
        )}</Show>
        <box flexDirection="row" flexWrap="wrap">
          <Show when={percent() !== undefined} fallback={<text fg={context.theme.text.muted}>Context unknown</text>}>
            <Gauge percent={percent()!} />
          </Show>
          <CacheClock id={props.id} prefix=" · " />
          <Show when={spend()}>{label => <text fg={context.theme.text.muted}>{` · ${label()}`}</text>}</Show>
        </box>
      </box>
    }
    function RunningAgents(props: { id: string, detail?: boolean }) {
      const active = createMemo(() => {
        if (!prefs().agents) return []
        const root = sessions.root(props.id)
        return agentEntries(context.data, root, props.detail)
      })
      const shown = createMemo(() => props.detail ? active() : active().slice(0, 4))
      const ids = createMemo(() => shown().map(row => row.id))
      const states = createMemo(() => new Map(shown().map(row => [row.id, row.state])))
      const [frame, setFrame] = createSignal(0)
      const animation = agentAnimation(setFrame)
      createEffect(() => animation.update(shown().some(row => row.state === "running")))
      onCleanup(animation.dispose)
      // One walk of the family for the whole list: a row reads its own total out of it, so a cost that changes does not
      // rebuild the family once for every row on screen.
      const spends = createMemo(() => prefs().agentSpend && shown().length
        ? familySpends(familyEntries(sessions, sessions.root(props.id)))
        : undefined)
      const heading = () => active().some(row => row.state !== "running") ? "Agents" : "Running agents"
      return (
        <Show when={shown().length}>
          <box flexDirection="column" gap={1} marginBottom={1}>
            <text fg={context.theme.text.base}><b>{`${heading()} · ${active().length}`}</b></text>
            <For each={ids()}>{id => <AgentRow id={id} state={states().get(id)!} frame={frame()} spend={spends()?.get(id)} />}</For>
            <Show when={shown().length < active().length}>
              <text fg={context.theme.text.muted}>{`+${active().length - shown().length} more · /cockpit`}</text>
            </Show>
          </box>
        </Show>
      )
    }
    function Cockpit(props: { id: string, detail?: boolean }) {
      const [data, setData] = createSignal<Awaited<ReturnType<typeof readSnapshot>>>()
      function color(tone: string) {
        const text = context.theme.text
        if (tone === "ticket") return accent(context.theme.syntax.keyword)
        if (tone === "success" || tone === "warning" || tone === "error" || tone === "info") return accent(text.feedback[tone].base)
        return tone === "muted" ? text.muted : text.base
      }
      const [notice, setNotice] = createSignal("")
      const root = createMemo(() => sessions.root(props.id))
      const directory = createMemo(() => sessions.get(root())?.location?.directory)
      const workspace = createMemo(() => sessions.get(root())?.location?.workspaceID)
      const lines = createMemo(() => snapshotLines(data(), props.detail, Boolean(notice())))
      const start = snapshotRefresh((value: ReturnType<typeof data>, message: string) => {
        setData(value)
        setNotice(message)
      })
      createEffect(() => {
        revision()
        const target = localTarget(context.options.binary, directory(), root(), workspace())
        // A child marks a plan under its own id, so the loaded family goes with the root's: read at each poll, and kept
        // out of the refresh's key, so a growing family neither clears the rows nor restarts the poll. The first poll reads
        // it inside this effect, so the reads are untracked: tracked, each child the TUI loads would restart the poll.
        const family = target && { ...target, members: () => untrack(() => memberIds(sessions.family(root()), root(), id => sessions.get(id)?.time?.created)) }
        const stop = start(family, prefs())
        if (stop) onCleanup(stop)
      })
      return (
        <box flexDirection="column">
          <text fg={context.theme.text.base}><b>Aidrian</b></text>
          <For each={lines()}>{line => (
            <text fg={context.theme.text.base}><For each={line}>{part => (
              <span style={{ fg: color(part.tone) }}>{part.bold ? <b>{part.text}</b> : part.text}</span>
            )}</For></text>
          )}</For>
          <Show when={notice()}><text fg={context.theme.text.muted}>{notice()}</text></Show>
          <Show when={!notice() && !lines()?.length}><text>No active items</text></Show>
        </box>
      )
    }

    context.ui.slot({
      prepend: "sidebar.content",
      render: props => (
        <>
          <Show when={context.options.contextMeter === true}>
            <box marginBottom={1}><ContextMeter id={props.sessionID} /></box>
          </Show>
          <Show when={visible() && context.ui.panel.current()?.name !== panelName}>
            <RunningAgents id={props.sessionID} />
            <Cockpit id={props.sessionID} />
            <Show when={context.options.contextMeter !== true}><CacheClock id={props.sessionID} /></Show>
          </Show>
          <Show when={visible() && providersEnabled()}>
            <Subscriptions id={props.sessionID} />
          </Show>
        </>
      ),
    })
    context.ui.slot({
      after: "prompt.footer.status",
      render: props => {
        const label = createMemo(() => prefs().profile ? profileLabel(sessions, props.sessionID) : undefined)
        return (
          <Show when={props.mode === "normal" && props.showDetails && label()}>
            <text fg={context.theme.text.muted} wrapMode="none" truncate flexShrink={1} minWidth={0}>{label()}</text>
          </Show>
        )
      },
    })
    // OpenCode gives a key to the focused renderable alone, and the panel's `scrollbox` never is one: `pane.focus.right`
    // focuses the host's own session-panel box. A `focused` prop is not the answer, because on 2.6.7 it is not a
    // declaration that a renderable may answer keys but an imperative run at mount: it calls `focus()` on a box that is
    // focusable by default, and the host's `changeFocus` blurs whatever held focus. So the panel's keys are commands in
    // the layer below instead, held to the panel being open by `enabled`, each calling the same `scrollBy` with the same
    // amount and unit as the host's own scrollbar handler.
    type Scroller = { scrollBy(amount: number, unit: "viewport" | "content"): void, scrollX: boolean }
    let panelView: Scroller | undefined
    const onPanel = () => panelView !== undefined && context.ui.panel.current()?.name === panelName
    // `across` is the host's own guard on the horizontal keys: its scrollbar handler answers them only while the bar is
    // horizontal and otherwise leaves the key to whatever is focused, and this box scrolls vertically alone. So the
    // pair is bound and inert. It is not enough on its own to make them work: a numeric `scrollBy` goes to the vertical
    // bar whatever the box does (`scrollBy(e,t){if(typeof e==="number")this.verticalScrollBar.scrollBy(e,t)` at
    // 2.6.7's :154049181), so a `scrollX` panel would also need the object form, `scrollBy({ x: amount, y: 0 }, unit)`,
    // for these two alone. Without the guard they would scroll it up and down instead.
    const scrollCommand = (name: string, bind: string, title: string, amount: number,
      unit: "viewport" | "content", across = false) => ({
      id: `aidrian.cockpit.scroll.${name}`, bind, title, group: "Aidrian",
      enabled: () => onPanel() && (!across || panelView?.scrollX === true),
      run: () => { panelView?.scrollBy(amount, unit) },
    })
    // The eight keys the host's scrollbar binds, read from its own `handleKeyPress`, rather than the three its diff
    // layer names: a plugin's command table inherits nothing the host binds to that scrollbar later, so it binds the
    // whole set the host binds today.
    const scrollCommands = [
      scrollCommand("left", "left,h", "Scroll cockpit left", -0.2, "viewport", true),
      scrollCommand("right", "right,l", "Scroll cockpit right", 0.2, "viewport", true),
      scrollCommand("up", "up,k", "Scroll cockpit up", -0.2, "viewport"),
      scrollCommand("down", "down,j", "Scroll cockpit down", 0.2, "viewport"),
      scrollCommand("page-up", "pageup", "Scroll cockpit up a page", -0.5, "viewport"),
      scrollCommand("page-down", "pagedown", "Scroll cockpit down a page", 0.5, "viewport"),
      scrollCommand("start", "home", "Scroll cockpit to the top", -1, "content"),
      scrollCommand("end", "end", "Scroll cockpit to the bottom", 1, "content"),
    ]
    context.ui.slot({
      append: "session.panel",
      render: panel => (
        <Show when={panel.name === panelName}>
          {/* The host calls a ref once, with the element, and never again on unmount, so a closed panel would leave
              this pointing at a destroyed box. The cleanup runs with the branch this element belongs to. */}
          <scrollbox ref={(element: Scroller) => {
            panelView = element
            onCleanup(() => { panelView = undefined })
          }}>
            <Show when={prefs().contextDetail}>
              <box marginBottom={1}><ContextMeter id={panel.sessionID} detail /></box>
            </Show>
            <RunningAgents id={panel.sessionID} detail />
            <Cockpit id={panel.sessionID} detail />
          </scrollbox>
        </Show>
      ),
    })
    context.ui.slot({
      append: "app",
      render: () => {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            ...menu.commands,
            {
              id: "aidrian.codex-limits", palette: true,
              title: codexEnabled(providerOptions())
                ? "Aidrian: Hide Codex limits" : "Aidrian: Show Codex limits",
              run: () => updateAccount(state => {
                state.codex = !codexEnabled(providerOptions())
              }),
            },
            { id: panelName, palette: true, title: "Aidrian: Open cockpit", slash: { name: "cockpit" }, run: () => { context.ui.panel.open(panelName) } },
            { id: "aidrian.toggle", palette: true, title: "Aidrian: Toggle sidebar section", run: () => { setVisible(v => !v) } },
            { id: "aidrian.refresh", palette: true, title: "Aidrian: Refresh cockpit", run: () => { refresh(n => n + 1) } },
            handoffEstimate(context),
            ...manual,
            ...scrollCommands,
          ],
        }))
        return null
      },
    })
    // A background handoff of the session this terminal shows moves the terminal to the new session.
    const follow = handoffFollow(context)
    const unwatch = routeWatch(context, follow, { createRoot, createEffect })
    return () => {
      clearInterval(clock)
      unwatch()
      follow()
    }
  },
})
