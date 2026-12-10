/** @jsxImportSource @opentui/solid */
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import type { SidebarModel, SidebarTaskLine } from "./sidebar.ts"
import { sidebarOverflow } from "./sidebar.ts"

export type SidebarViewProps = {
  model: () => SidebarModel
  taskTotal?: () => number
  onOpenBoard: () => void
  onOpenSlice: (task: string) => void
  onJumpChild: (sessionID: string) => void
  onRefresh?: () => void
}

function Section(props: { title: string; children: any }) {
  const ctx = usePlugin()
  return (
    <box flexDirection="column" gap={0}>
      <text fg={ctx.theme.text.muted}>{props.title}</text>
      {props.children}
    </box>
  )
}

function lineForTask(task: SidebarTaskLine) {
  const name = task.title && task.title !== task.id ? `${task.id} ${task.title}` : task.id
  const clipped = name.length > 28 ? `${name.slice(0, 27)}…` : name
  return `${task.glyph} ${clipped}  ${task.status}`
}

function SidebarBody(props: SidebarViewProps) {
  const ctx = usePlugin()
  const model = () => props.model()
  const focusables = () => {
    const m = model()
    const rows: { kind: "task" | "agent"; task: string; session?: string }[] = []
    for (const task of m.tasks) rows.push({ kind: "task", task: task.id, session: task.session })
    for (const agent of m.agents) rows.push({ kind: "agent", task: agent.task, session: agent.session })
    for (const id of m.attention.decide) {
      if (!rows.some((row) => row.task === id)) rows.push({ kind: "task", task: id })
    }
    return rows
  }
  const [cursor, setCursor] = createSignal(0)

  createEffect(() => {
    const n = focusables().length
    setCursor((current) => (n === 0 ? 0 : Math.min(current, n - 1)))
  })

  ctx.keymap.layer(() => ({
    commands: [
      {
        bind: "up,k",
        run: () => setCursor((current) => Math.max(0, current - 1)),
      },
      {
        bind: "down,j",
        run: () =>
          setCursor((current) => {
            const n = focusables().length
            return n === 0 ? 0 : Math.min(n - 1, current + 1)
          }),
      },
      {
        bind: "b",
        run: () => props.onOpenBoard(),
      },
      {
        bind: "enter,return",
        run: () => {
          const row = focusables()[cursor()]
          if (row) props.onOpenSlice(row.task)
        },
      },
      {
        bind: "g",
        run: () => {
          const row = focusables()[cursor()]
          if (row?.session) props.onJumpChild(row.session)
          else if (row) props.onOpenSlice(row.task)
        },
      },
      {
        bind: "r",
        run: () => props.onRefresh?.(),
      },
    ],
  }))

  const activeTask = () => focusables()[cursor()]?.task

  return (
    <box flexDirection="column" width="100%" gap={1} paddingTop={1}>
      <Show when={model().kind === "missing-home"}>
        <text fg={ctx.theme.text.muted}>Chief: not initialised</text>
        <text fg={ctx.theme.text.muted}>Run install from the palette</text>
      </Show>

      <Show when={model().kind === "empty"}>
        <text fg={ctx.theme.text.muted}>{model().strip}</text>
      </Show>

      <Show when={model().kind === "child"}>
        <box flexDirection="column" gap={0}>
          <text fg={ctx.theme.text.base}>
            Child · {model().child?.task}  {model().child?.status}
          </text>
          <Show when={model().child?.model}>
            <text fg={ctx.theme.text.muted}>{model().child?.model}</text>
          </Show>
          <Show when={model().child?.briefTitle}>
            <text fg={ctx.theme.text.muted}>of {model().child?.briefTitle}</text>
          </Show>
        </box>
      </Show>

      <Show when={model().kind === "chief"}>
        <Show when={model().brief}>
          <Section title="Session">
            <text fg={ctx.theme.text.base}>{model().brief?.title}</text>
            <Show when={model().brief?.goal}>
              <text fg={ctx.theme.text.muted}>Goal: {model().brief?.goal}</text>
            </Show>
          </Section>
        </Show>

        <Show when={model().tasks.length > 0}>
          <Section title="Tasks">
            <For each={model().tasks}>
              {(task) => (
                <text
                  fg={
                    activeTask() === task.id || task.status === "needs-decision"
                      ? ctx.theme.text.base
                      : ctx.theme.text.muted
                  }
                >
                  {lineForTask(task)}
                </text>
              )}
            </For>
            <Show when={sidebarOverflow(props.taskTotal?.() ?? model().tasks.length, model().tasks.length)}>
              {(extra) => <text fg={ctx.theme.text.muted}>{extra()}</text>}
            </Show>
          </Section>
        </Show>

        <Show when={model().agents.length > 0}>
          <Section title="Agents">
            <For each={model().agents}>
              {(agent) => (
                <text fg={activeTask() === agent.task ? ctx.theme.text.base : ctx.theme.text.muted}>
                  {agent.agent}
                  {agent.model ? `  · ${agent.model}` : ""}
                  {agent.tag ? `  ${agent.tag}` : ""}
                </text>
              )}
            </For>
          </Section>
        </Show>

        <Show when={model().trees.length > 0}>
          <Section title="Trees">
            <For each={model().trees}>
              {(tree) => (
                <text fg={ctx.theme.text.muted}>
                  {tree.worktree}  {tree.branch}  +{tree.ahead}
                  {tree.pr ? `  ${tree.pr}` : ""}
                </text>
              )}
            </For>
          </Section>
        </Show>

        <Show when={model().spendLine}>
          <Section title="Spend">
            <text fg={ctx.theme.text.muted}>{model().spendLine}</text>
          </Section>
        </Show>

        <Show
          when={
            model().attention.decide.length ||
            model().attention.findings.length ||
            model().attention.verifyFail.length ||
            model().attention.needsPr.length
          }
        >
          <Section title="Attention">
            <For each={model().attention.decide}>
              {(id) => <text fg={ctx.theme.text.base}>Decide: {id}</text>}
            </For>
            <Show when={model().attention.findings.length}>
              <text fg={ctx.theme.text.muted}>
                Findings ! ({model().attention.findings.join(", ")})
              </text>
            </Show>
            <Show when={model().attention.verifyFail.length}>
              <text fg={ctx.theme.text.muted}>
                Verify fail ({model().attention.verifyFail.join(", ")})
              </text>
            </Show>
            <Show when={model().attention.needsPr.length}>
              <text fg={ctx.theme.text.muted}>
                Needs PR ({model().attention.needsPr.join(", ")})
              </text>
            </Show>
          </Section>
        </Show>
      </Show>

      <text fg={ctx.theme.text.muted}>{model().hints}</text>
    </box>
  )
}

export function createSidebarRender(props: SidebarViewProps) {
  return () => <SidebarBody {...props} />
}

export type FooterStatusProps = {
  line: () => string
}

export function createFooterStatusRender(props: FooterStatusProps) {
  return () => {
    const ctx = usePlugin()
    return <text fg={ctx.theme.text.muted}>{props.line()}</text>
  }
}

// Keep a live subscription hook usable from setup without mounting Solid tests.
export function watchSidebarPoll(ms: number, tick: () => void) {
  const id = setInterval(tick, ms)
  return () => clearInterval(id)
}

export function useSidebarPoll(ms: number, tick: () => void) {
  createEffect(() => {
    const stop = watchSidebarPoll(ms, tick)
    onCleanup(stop)
  })
}
