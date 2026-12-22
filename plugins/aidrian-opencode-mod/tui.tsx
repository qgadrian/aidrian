import { Plugin } from "@opencode/plugin/tui"
import { RGBA } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { manualHandoff } from "./manual-handoff.mjs"
import { handoffEstimate } from "./handoff-estimate.mjs"
import { localTarget, readSnapshot } from "./snapshot.mjs"
import { profileLabel, snapshotLines } from "./rows.mjs"
import { agentModel, contextUsage, meter, promptCache, sessionTokenLabel, tokenLabel } from "./meter.mjs"
import { codexEnabled, countdown, sessionUsage, subscriptions, usageLabel, usageThresholds, windowLabel } from "./subscriptions.mjs"
import { resolveProviderOptions, settings } from "./settings.mjs"
import { cacheTone, cacheWords } from "../aidrian-claude-mod/lib/cache-clock.mjs"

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
    function CacheClock(props: { id: string }) {
      const cache = createMemo(() => promptCache(
        sessions.message.list(props.id), sessions.get(props.id), context.options.cacheTtlSeconds, now(),
      ))
      const color = () => {
        const value = cache()
        const theme = context.theme.text
        if (!value) return theme.muted
        const tone = cacheTone(value.left, value.ttl)
        if (tone === "cold") return accent(theme.feedback.info.base)
        if (tone === "warm") return accent(context.theme.syntax.keyword)
        return accent(theme.feedback[tone].base)
      }
      return <text fg={color()}>{cache() ? `Cache · est. ${cacheWords(cache()!.left, "", " left")}` : "Cache · TTL unknown"}</text>
    }
    function Gauge(props: { percent: number, thresholds?: number[] }) {
      const bar = createMemo(() => meter(props.percent, props.thresholds))
      const shade = () => {
        const { base, feedback } = context.theme.text
        const a = feedback.warning.base
        const b = feedback.error.base
        const orange = RGBA.fromValues((a.r + b.r) / 2, (a.g + b.g) / 2, (a.b + b.b) / 2)
        return [base, accent(a), accent(orange), accent(b)][bar().level]
      }
      return (
        <text fg={shade()}>
          <span style={{ fg: bar().level ? shade() : accent(context.theme.text.feedback.success.base) }}>{bar().filled}</span>
          <span style={{ fg: context.theme.text.muted }}>{bar().empty}</span>{` ${bar().label}`}
        </text>
      )
    }
    function ContextMeter(props: { id: string }) {
      const session = () => sessions.get(props.id)
      const cost = () => sessions.cost(props.id)
      const children = () => session()?.parentID ? 0 : cost() - (session()?.cost ?? cost())
      const sessionTokens = createMemo(() => sessionTokenLabel(session()))
      const usage = createMemo(() => contextUsage(
        sessions.message.list(props.id), context.data.location.model.list(session()?.location), session()?.revert?.messageID,
      ))
      return (
        <Show when={usage() || sessionTokens() || cost() > 0}>
          <box flexDirection="column">
            <text fg={context.theme.text.base}><b>Context</b></text>
            <Show when={usage()}>{value => <>
              <Show when={value().percent !== undefined}><Gauge percent={value().percent!} /></Show>
              <text fg={context.theme.text.muted}>{tokenLabel(value())}</text>
              <Show when={value().cached !== undefined}>
                <text fg={context.theme.text.muted}>{value().cold ? "Cold start · 0% cached" : `${value().cached}% cached`}</text>
              </Show>
              <CacheClock id={props.id} />
            </>}</Show>
            <Show when={sessionTokens()}>{label => <text fg={context.theme.text.muted}>{label()}</text>}</Show>
            <Show when={cost() > 0}><text fg={context.theme.text.muted}>{`$${cost().toFixed(2)} spent`}</text></Show>
            <Show when={children() > 0}><text fg={context.theme.text.muted}>{`$${children().toFixed(2)} subagents`}</text></Show>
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
      createEffect(() => {
        revision()
        const location = sessions.get(props.id)?.location
        const ids = providers()
        const options = providerOptions()
        setGroups([])
        setLoaded(false)
        if (location?.directory !== process.cwd()) return
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout>
        async function refreshLimits() {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
          const go = async () => (await context.client.experimental.usage.limits({ location }, { signal })).data?.go
          const next = await subscriptions(options, go, signal, ids)
          if (controller.signal.aborted) return
          setGroups(next)
          setLoaded(true)
          timer = setTimeout(refreshLimits, 120000)
        }
        void refreshLimits()
        onCleanup(() => {
          controller.abort()
          clearTimeout(timer)
        })
      })
      const visibleGroups = createMemo(() => [
        ...usage().map(row => ({ ...row, discovered: false })),
        ...groups().filter(g => !usage().some(row => row.id === g.id))
          .map(g => ({ id: g.id, tokens: 0, cost: 0, discovered: true })),
      ].map(row => {
        const group = groups().find(g => g.id === row.id)
        const limits = group?.limits.filter(item => item.resetsAt > now() && now() - item.at < 600000) ?? []
        const provider = context.data.location.provider.list(sessions.get(props.id)?.location)?.find(p => p.id === row.id)
        const name = limits.length ? group?.name : provider?.name
        const options = providerOptions()
        const configured = row.id === "openai" && codexEnabled(options)
          || row.id === "anthropic" && options.shareLimits
          || row.id === "opencode-go" && options.goLimits !== false
        const unavailable = loaded() && configured && !limits.length
        return { name: name ?? row.id, usage: usageLabel(row, prefs().showEmpty && !row.discovered), limits, unavailable }
      }).filter(group => group.usage || group.limits.length || group.unavailable))
      return (
        <Show when={visibleGroups().length}>
          <box flexDirection="column">
            <text fg={context.theme.text.base}><b>{prefs().family ? "Provider usage · family" : "Provider usage"}</b></text>
            <For each={visibleGroups()}>{group => <>
              <text fg={context.theme.text.base}>{group.name}</text>
              <Show when={group.usage}><text fg={context.theme.text.muted}>{group.usage}</text></Show>
              <Show when={group.unavailable}><text fg={context.theme.text.muted}>No account limit reading</text></Show>
              <For each={group.limits}>{item => (
                <box flexDirection="row" flexWrap="wrap">
                  <text fg={context.theme.text.base}>{`${windowLabel(item.kind)} `}</text>
                  <Gauge percent={item.percent} thresholds={usageThresholds} />
                  <text fg={context.theme.text.muted}>{` ↻${countdown(item.resetsAt - now())}`}</text>
                </box>
              )}</For>
            </>}</For>
          </box>
        </Show>
      )
    }
    function AgentRow(props: { id: string }) {
      const session = () => sessions.get(props.id)
      const messages = () => sessions.message.list(props.id)
      const model = createMemo(() => agentModel(messages(), session()))
      const percent = createMemo(() => contextUsage(
        messages(), context.data.location.model.list(session()?.location), session()?.revert?.messageID,
      )?.percent)
      if (!messages().length) void sessions.message.sync(props.id).catch(() => {})
      return <box flexDirection="column">
        <text fg={accent(context.theme.text.feedback.info.base)}>{`◐ ${session()?.title || "Running agent"}`}</text>
        <Show when={model()}>{ref => (
          <text fg={context.theme.text.muted}>{`${ref().providerID}/${ref().id} · ${ref().variant ?? "effort unknown"}`}</text>
        )}</Show>
        <Show when={percent() !== undefined} fallback={<text fg={context.theme.text.muted}>Context unknown</text>}>
          <Gauge percent={percent()!} />
        </Show>
        <CacheClock id={props.id} />
      </box>
    }
    function RunningAgents(props: { id: string, detail?: boolean }) {
      const active = createMemo(() => {
        if (!prefs().agents) return []
        const root = sessions.root(props.id)
        return sessions.family(root).filter(id => id !== root && sessions.status(id) === "running")
      })
      const shown = createMemo(() => props.detail ? active() : active().slice(0, 4))
      return (
        <Show when={shown().length}>
          <box flexDirection="column" gap={1} marginBottom={1}>
            <text fg={context.theme.text.base}><b>{`Running agents · ${active().length}`}</b></text>
            <For each={shown()}>{id => <AgentRow id={id} />}</For>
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
      const lines = createMemo(() => snapshotLines(data(), props.detail, Boolean(notice())))
      createEffect(() => {
        revision()
        const id = root()
        const config = prefs()
        const target = localTarget(context.options.binary, directory(), id)
        setData(undefined)
        if (!target) {
          setNotice("Local snapshot unavailable")
          return
        }
        const controller = new AbortController()
        const { signal } = controller
        let timer: ReturnType<typeof setTimeout>
        async function update() {
          try {
            const value = await readSnapshot(target, signal, config.ticketPrefixes, config)
            if (signal.aborted) return
            setData(value)
            setNotice("")
          } catch {
            if (signal.aborted) return
            setNotice(data() ? "Snapshot stale" : "Snapshot unavailable")
          }
          timer = setTimeout(update, config.seconds * 1000)
        }
        setNotice("Loading…")
        void update()
        onCleanup(() => {
          controller.abort()
          clearTimeout(timer)
        })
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
    context.ui.slot({
      append: "session.panel",
      render: panel => (
        <Show when={panel.name === panelName}>
          <scrollbox>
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
          ],
        }))
        return null
      },
    })
    return () => clearInterval(clock)
  },
})
