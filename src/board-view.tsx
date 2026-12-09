/** @jsxImportSource @opentui/solid */
import { For, Show, createSignal } from "solid-js"
import { usePlugin } from "@opencode/plugin/tui"
import {
  cardLines,
  clampCursor,
  columnHeading,
  groupColumns,
  initialCursor,
  moveCard,
  moveColumn,
  selectedRow,
  visibleColumns,
  type BoardRenderFactory,
  type BoardRenderProps,
  type TaskRow,
} from "./board.ts"

function Board(props: BoardRenderProps) {
  const ctx = usePlugin()
  const columns = () => groupColumns(props.rows)
  const [cursor, setCursor] = createSignal(initialCursor(columns(), props.width))

  const view = () => visibleColumns(columns(), cursor(), props.width)
  const selected = () => selectedRow(columns(), view().cursor)

  ctx.keymap.layer(() => ({
    commands: [
      {
        bind: "left,h",
        run: () => setCursor((current) => moveColumn(columns(), current, props.width, -1)),
      },
      {
        bind: "right,l",
        run: () => setCursor((current) => moveColumn(columns(), current, props.width, 1)),
      },
      {
        bind: "up,k",
        run: () => setCursor((current) => moveCard(columns(), current, props.width, -1)),
      },
      {
        bind: "down,j",
        run: () => setCursor((current) => moveCard(columns(), current, props.width, 1)),
      },
      {
        bind: "enter,return",
        run: () => {
          const row = selected()
          if (row) props.onPick(row.task)
        },
      },
      {
        bind: "i",
        run: () => props.onInstall(),
      },
      {
        bind: "escape",
        run: () => props.onDismiss(),
      },
    ],
  }))

  // Keep the cursor valid if the host refreshes rows while the dialog stays open.
  setCursor((current) => clampCursor(columns(), current, props.width))

  return (
    <box flexDirection="column" width="100%" gap={1} padding={1}>
      <text fg={ctx.theme.text.base}>Chief of staff</text>
      <box flexDirection="row" width="100%" gap={1} flexGrow={1}>
        <For each={view().columns}>
          {(column) => {
            const activeColumn = () => column.id === columns()[view().cursor.column]?.id
            return (
              <box
                flexDirection="column"
                flexGrow={1}
                flexBasis={0}
                border={true}
                borderColor={activeColumn() ? ctx.theme.border.base : ctx.theme.text.muted}
                padding={1}
                gap={1}
              >
                <text fg={activeColumn() ? ctx.theme.text.base : ctx.theme.text.muted}>{columnHeading(column)}</text>
                <Show when={column.rows.length > 0} fallback={<text fg={ctx.theme.text.muted}> </text>}>
                  <For each={column.rows}>
                    {(row: TaskRow, index) => {
                      const active = () => activeColumn() && index() === view().cursor.card
                      return (
                        <box
                          flexDirection="column"
                          backgroundColor={active() ? ctx.theme.background.selection : undefined}
                          paddingLeft={1}
                          paddingRight={1}
                        >
                          <For each={cardLines(row)}>
                            {(line, lineIndex) => (
                              <text
                                fg={
                                  active() || lineIndex() === 0 ? ctx.theme.text.base : ctx.theme.text.muted
                                }
                              >
                                {line}
                              </text>
                            )}
                          </For>
                        </box>
                      )
                    }}
                  </For>
                </Show>
              </box>
            )
          }}
        </For>
      </box>
      <text fg={ctx.theme.text.muted}>←→ columns  ↑↓ cards  Enter brief  i install  Esc</text>
    </box>
  )
}

export const createBoardRender: BoardRenderFactory = (props) => () => <Board {...props} />
