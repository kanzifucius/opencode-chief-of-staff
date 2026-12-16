import { parseDelegate, type Config } from "../config/resolve.ts";
import type { Store } from "../store/paths.ts";
import { loadTask, upsertTask } from "../store/tasks.ts";
import { applyRouteGates } from "../routing/gates.ts";
import {
  parseRouteLabel,
  resolveRouteLabel,
  type RouteInput,
} from "../routing/labels.ts";
import { type RunId } from "../store/identifiers.ts";
import { routeRun } from "../store/runs.ts";
import { selectRouteModel, type Listed } from "../routing/model.ts";
import { handoffNotes } from "../routing/notes.ts";

// What the plugin knows about a child session it started: enough to move it and to check it afterwards.
// `call` is the parent tool call, so the narration of this child can be attached to that result.
export type Job = {
  runId?: RunId;
  requested?: string;
  parent: string;
  task: string;
  label: string;
  worktree?: string;
  report?: string;
  reviewRevision?: string;
  previousReport?: string;
  call?: string;
  // Set when this instance tried to move the child and the move failed. Not written to a file.
  moveError?: string;
};

export type RouterCustoms = {
  // Allowlisted ids for `[agent/<name>]`. Mapped agents are always accepted from config.
  allow: readonly string[];
};

export function makeDelegateTask(
  cfg: Config,
  store: Store,
  models: () => Promise<readonly Listed[]>,
  customs: RouterCustoms = { allow: [] },
  sessionModel?: (sessionID: string) => Promise<string | undefined>,
) {
  const strong = new Map<string, number>();
  const delegates = parseDelegate(cfg.delegate);
  const allow = new Set([...cfg.allowAgents, ...customs.allow]);
  let chiefUnread = false;

  return async (event: {
    sessionID: string;
    id?: string;
    input: RouteInput;
  }) => {
    const input = { ...event.input };
    const parsed = parseRouteLabel(input.description, input.sessionID);
    const reject = (message: string) => new Error(message);
    // Drop any model the caller passed. Built-in and mapped profile roles set one below; pass-through leaves the agent model.
    delete input.model;
    // New delegations need a label. A follow-up may omit it to keep the child's model.
    if (parsed.label !== undefined || !parsed.followUp) {
      const route = resolveRouteLabel(
        cfg,
        input,
        allow,
        delegates,
        parsed,
        reject,
      );
      const gate = await applyRouteGates(
        cfg,
        store,
        input,
        route,
        delegates,
        reject,
      );
      const handoff = await handoffNotes(
        cfg,
        store,
        input,
        route,
        gate,
        event.sessionID,
        event.id,
        reject,
      );
      const choice = await selectRouteModel(
        cfg,
        store,
        input,
        route,
        gate,
        models,
        strong,
        event.sessionID,
        sessionModel,
        chiefUnread,
        reject,
      );
      chiefUnread = choice.chiefUnread;
      const routeNote = [route.corrected, choice.independence]
        .filter(Boolean)
        .join("; ");
      const tracking = handoff.track && {
        ref: handoff.track.ref,
        job: await routeRun(
          store,
          handoff.track.ref,
          handoff.track.job,
          input.agent,
          choice.pickedModel,
          routeNote,
        ),
      };
      const task = route.task;
      const kind = route.kind;
      const label = route.label;
      // Read-only delegations ([lookup], [map], read-only mapped agents) name a topic, not a task.
      // They only refresh a record that already exists; they never create one.
      const records =
        Boolean(task) &&
        kind !== "map" &&
        (route.work ||
          kind === "custom" ||
          kind === "agent" ||
          label === "escalate" ||
          Boolean(await loadTask(store, task)));
      if (task && records) {
        if (!(await loadTask(store, task))) {
          throw reject(`${task} is not a task. Open it with task_open first; every task belongs to a session.`);
        }
        await upsertTask(store, task, {
          ...(choice.tier ? { tier: choice.tier } : {}),
          ...(choice.pickedModel ? { model: choice.pickedModel } : {}),
          agent: input.agent,
          corrected: routeNote || undefined,
        });
      }
      return { input, route, choice, tracking, notes: handoff.notes };
    }
    return { input };
  };
}
