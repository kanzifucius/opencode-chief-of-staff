import path from "node:path";
import { samePath } from "../agents/lockdown.ts";
import type { Config } from "../config/resolve.ts";
import { WRITE_TOOLS } from "../policy/context.ts";
import { isPluginTool, pluginToolRefusal } from "../policy/tool-access.ts";
import { reviewAxisOf } from "../policy/review.ts";
import type { Job } from "../routing/router.ts";
import type { Store } from "../store/paths.ts";
import { frictionSession, recordFriction } from "../store/friction.ts";
import { frontierRefusal, listTasks } from "../store/tasks.ts";

// `git push`, allowing for git's own options before the subcommand (git -C dir push), but not `git stash push`.
function editTarget(input: unknown) {
  if (!input || typeof input !== "object") return "";
  const row = input as Record<string, unknown>;
  for (const key of ["path", "filePath", "file"]) {
    if (typeof row[key] === "string" && row[key]) return row[key] as string;
  }
  return "";
}

export function protectedChiefPath(
  store: { stateDir: string },
  cfg: { wikiPath: string; areaRoot: string },
  target: string,
) {
  const abs = path.posix.normalize(target.replace(/\\/g, "/"));
  const roots = [store.stateDir, cfg.wikiPath, cfg.areaRoot].map((root) =>
    root.replace(/\\/g, "/").replace(/\/+$/, ""),
  );
  return roots.some(
    (root) =>
      root &&
      (abs === root || abs.startsWith(`${root}/`) || abs.includes(`/${root}/`)),
  );
}

export const PUSH =
  /(?:^|[\s;&|('"`])git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+push(?:[\s'"`)]|$)/;

export type BeforeHost = {
  ctx: any;
  cfg: Config;
  store: Store | undefined;
  here: string;
  atHome: boolean;
  route: ((event: any) => Promise<void>) | undefined;
  jobOf: (sessionID: string) => Promise<Job | undefined>;
  activity: Map<string, string[]> | undefined;
};

export async function registerBeforeHook(host: BeforeHost) {
  const { ctx, cfg, store, here, atHome, route, jobOf, activity } = host;
  await ctx.tool.hook("execute.before", async (event: any) => {
    if (
      event.tool === "shell" &&
      event.agent === "chief" &&
      PUSH.test(String((event.input as { command?: unknown }).command ?? ""))
    ) {
      const command = String(
        (event.input as { command?: unknown }).command ?? "",
      );
      // The push guard applies to the chief only. Other agents are governed by their own permissions.
      const push = cfg.push;
      if (push === "deny")
        throw new Error(
          "Pushing is left to the user. Say which branch is ready to push instead.",
        );
      if (push === "ask") {
        await ctx.permission.assert({
          sessionID: event.sessionID,
          agent: event.agent,
          action: "shell",
          resources: [command],
          save: ["git push *"],
          metadata: {
            reason:
              "Pushing leaves the machine. Approve only if this branch should go to the remote.",
          },
          source: { type: "tool", messageID: event.messageID, id: event.id },
        });
      }
    }
    if (isPluginTool(event.tool)) {
      const refusal = pluginToolRefusal(event.tool, event.agent, cfg);
      if (refusal) throw new Error(refusal);
    }
    if (cfg.worktrees) {
      // A child bound to a worktree does nothing anywhere else: not before it is moved, and not if it moves away.
      const job = await jobOf(event.sessionID);
      if (
        job?.worktree &&
        job.worktree !== here &&
        event.tool !== "opencode_session_move"
      )
        throw new Error(
          `This session must work in ${job.worktree}, not ${here}. Call opencode_session_move with that directory, then continue.`,
        );
      if (atHome && event.tool === "opencode_worktree_create")
        throw new Error(
          "From the home repo this tool makes a worktree of the home repo itself. For a sub-repo, call task_worktree with the task id and the sub-repo.",
        );
    }
    if (route && event.tool === "subagent") {
      try {
        await route(event);
      } catch (error) {
        if (store) {
          const input = (event.input ?? {}) as { description?: string };
          const task = /^\[[a-z][a-z0-9/-]*\]\s+([A-Za-z0-9][\w.-]*)/.exec(input.description ?? "")?.[1];
          const session = await frictionSession(store, event.sessionID, task);
          if (session)
            await recordFriction(store, { session, tool: "delegate", task, message: error instanceof Error ? error.message : String(error) });
        }
        throw error;
      }
    }
    // The write tool may save the axis report. Every other writer, and every other path, is refused.
    if (
      event.agent === "reviewer" &&
      (WRITE_TOOLS as readonly string[]).includes(event.tool)
    ) {
      const job = await jobOf(event.sessionID);
      const report = job && reviewAxisOf(job.label) ? job.report : undefined;
      const target = editTarget(event.input);
      if (event.tool !== "write" || !report || !samePath(target, report)) {
        throw new Error(
          report
            ? `A reviewer may only use the write tool on its report at ${report}.`
            : "A reviewer has no report to write.",
        );
      }
    }
    // Self-impl is a chief product edit, not a delegation. Refuse it while that task's blocker is open.
    if (
      store &&
      event.agent === "chief" &&
      (WRITE_TOOLS as readonly string[]).includes(event.tool)
    ) {
      const target = editTarget(event.input);
      // A patch tool carries its paths in the patch text, so no single target can be checked.
      if (!target || !protectedChiefPath(store, cfg, target)) {
        const files = await listTasks(store);
        const abs = path.posix.normalize(target.replace(/\\/g, "/"));
        const hit =
          target &&
          files.find((file) => {
            const tree = file.worktree?.replace(/\\/g, "/").replace(/\/+$/, "");
            if (!tree) return false;
            return abs === tree || abs.startsWith(`${tree}/`);
          });
        // A path inside a worktree belongs to that task. A home product edit is refused while any open task is still waiting.
        const waitingIds = hit
          ? [hit.task]
          : files
              .filter((file) => file.status !== "done")
              .map((file) => file.task);
        for (const id of waitingIds) {
          const blocked = await frontierRefusal(store, id);
          if (blocked) throw new Error(blocked);
        }
      }
    }
  });

  if (activity)
    await ctx.tool.hook("execute.after", async (event: any) => {
      if (event.tool !== "subagent" || event.status !== "completed") return;
      const lines = activity.get(event.id);
      if (!lines?.length) return;
      const result = event.result as {
        content?: unknown;
        metadata?: Record<string, unknown>;
      };
      const text = lines.map((line) => `Chief of staff: ${line}`).join("\n");
      result.metadata = {
        ...result.metadata,
        title: lines.at(-1),
        activity: [...lines],
      };
      if (typeof result.content === "string")
        result.content = `${text}\n\n${result.content}`;
      else if (Array.isArray(result.content))
        result.content = [{ type: "text", text }, ...result.content];
      activity.delete(event.id);
    });
}
