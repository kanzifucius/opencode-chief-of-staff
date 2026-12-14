import type { parseRouteLabel } from "../src/routing/labels.ts"
import type { BriefId, DelegationId, RunId, SessionId, TaskId, WorktreeId } from "../src/store/identifiers.ts"

declare const task: Exclude<ReturnType<typeof parseRouteLabel>["task"], "">
declare const session: SessionId
declare const run: RunId
const routed: TaskId = task
// @ts-expect-error A task key needs explicit conversion to a worktree key.
const worktree: WorktreeId = routed
// @ts-expect-error Session references are not necessarily brief slugs.
const brief: BriefId = session
// @ts-expect-error A run and a delegation are distinct.
const delegation: DelegationId = run
// @ts-expect-error A session cannot stand in for a routed task.
const swapped: typeof task = session
