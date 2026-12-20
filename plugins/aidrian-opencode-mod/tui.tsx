import { Plugin } from "@opencode/plugin/tui"
import { RGBA } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { localTarget, readSnapshot } from "./snapshot.mjs"
import { snapshotLines } from "./rows.mjs"

const panelName = "aidrian.cockpit"

export default Plugin.define({
  id: panelName,
  setup(context) {
    const sessions = context.data.session
    const [visible, setVisible] = createSignal(true)
    const [revision, refresh] = createSignal(0)
    function Cockpit(props: { id: string, detail?: boolean }) {
      const [data, setData] = createSignal<Awaited<ReturnType<typeof readSnapshot>>>()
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
      function color(tone: string) {
        const text = context.theme.text
        if (tone === "ticket") return accent(context.theme.syntax.keyword)
        if (tone === "success" || tone === "warning" || tone === "error") return accent(text.feedback[tone].base)
        return tone === "muted" ? text.muted : text.base
      }
      const [notice, setNotice] = createSignal("")
      const root = createMemo(() => sessions.root(props.id))
      const directory = createMemo(() => sessions.get(root())?.location?.directory)
      const agents = () => sessions.family(root()).filter(id => id !== root() && sessions.status(id) === "running")
      const lines = createMemo(() => snapshotLines(data(), props.detail, Boolean(notice())))
      createEffect(() => {
        revision()
        const id = root()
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
            const value = await readSnapshot(target, signal, context.options.ticketPrefixes)
            if (signal.aborted) return
            setData(value)
            setNotice("")
          } catch {
            if (signal.aborted) return
            setNotice(data() ? "Snapshot stale" : "Snapshot unavailable")
          }
          timer = setTimeout(update, 60000)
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
          <For each={agents()}>{id => <text fg={accent(context.theme.text.feedback.info.base)}>{`◐ ${sessions.get(id)?.title || "Running agent"}`}</text>}</For>
          <For each={lines()}>{line => (
            <text fg={context.theme.text.base}><For each={line}>{part => (
              <span style={{ fg: color(part.tone) }}>{part.bold ? <b>{part.text}</b> : part.text}</span>
            )}</For></text>
          )}</For>
          <Show when={notice()}><text fg={context.theme.text.muted}>{notice()}</text></Show>
          <Show when={!notice() && !lines()?.length && !agents().length}><text>No active items</text></Show>
        </box>
      )
    }

    context.ui.slot({
      prepend: "sidebar.content",
      render: props => (
        <Show when={visible() && context.ui.panel.current()?.name !== panelName}>
          <Cockpit id={props.sessionID} />
        </Show>
      ),
    })
    context.ui.slot({
      append: "session.panel",
      render: panel => (
        <Show when={panel.name === panelName}>
          <scrollbox><Cockpit id={panel.sessionID} detail /></scrollbox>
        </Show>
      ),
    })
    context.ui.slot({
      append: "app",
      render: () => {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            { id: panelName, palette: true, title: "Aidrian: Open cockpit", slash: { name: "cockpit" }, run: () => { context.ui.panel.open(panelName) } },
            { id: "aidrian.toggle", palette: true, title: "Aidrian: Toggle sidebar section", run: () => { setVisible(v => !v) } },
            { id: "aidrian.refresh", palette: true, title: "Aidrian: Refresh cockpit", run: () => { refresh(n => n + 1) } },
          ],
        }))
        return null
      },
    })
  },
})
