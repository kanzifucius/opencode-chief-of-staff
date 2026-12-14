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
import { KEY_FLAT_DEFAULTS, boardHints, type KeyFlatField } from "../config/keys.ts"
import { boardKeyLayer } from "./keymaps.ts"

export type BoardKeys = Pick<
  Record<KeyFlatField, string>,
  | "keyBoardLeft"
  | "keyBoardRight"
  | "keyBoardUp"
  | "keyBoardDown"
  | "keyBoardOpen"
  | "keyBoardInstall"
  | "keyBoardDismiss"
>

function Board(props: BoardRenderProps) {
  const ctx = usePlugin()
  const columns = () => groupColumns(props.rows)
  const [cursor, setCursor] = createSignal(initialCursor(columns(), props.width))
  const keys = (): BoardKeys => ({
    keyBoardLeft: props.keys?.keyBoardLeft ?? KEY_FLAT_DEFAULTS.keyBoardLeft,
    keyBoardRight: props.keys?.keyBoardRight ?? KEY_FLAT_DEFAULTS.keyBoardRight,
    keyBoardUp: props.keys?.keyBoardUp ?? KEY_FLAT_DEFAULTS.keyBoardUp,
    keyBoardDown: props.keys?.keyBoardDown ?? KEY_FLAT_DEFAULTS.keyBoardDown,
    keyBoardOpen: props.keys?.keyBoardOpen ?? KEY_FLAT_DEFAULTS.keyBoardOpen,
    keyBoardInstall: props.keys?.keyBoardInstall ?? KEY_FLAT_DEFAULTS.keyBoardInstall,
    keyBoardDismiss: props.keys?.keyBoardDismiss ?? KEY_FLAT_DEFAULTS.keyBoardDismiss,
  })

  const view = () => visibleColumns(columns(), cursor(), props.width)
  const selected = () => selectedRow(columns(), view().cursor)

  ctx.keymap.layer(() =>
    boardKeyLayer(keys(), {
      left: () => setCursor((current) => moveColumn(columns(), current, props.width, -1)),
      right: () => setCursor((current) => moveColumn(columns(), current, props.width, 1)),
      up: () => setCursor((current) => moveCard(columns(), current, props.width, -1)),
      down: () => setCursor((current) => moveCard(columns(), current, props.width, 1)),
      open: () => {
        const row = selected()
        if (row) props.onPick(row.task)
      },
      install: () => props.onInstall(),
      dismiss: () => props.onDismiss(),
    }),
  )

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
      <text fg={ctx.theme.text.muted}>{boardHints(keys())}</text>
    </box>
  )
}

export const createBoardRender: BoardRenderFactory = (props) => () => <Board {...props} />
