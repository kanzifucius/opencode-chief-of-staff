import { Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { agentSpecs } from "./agents.ts"
import { indexTool } from "./areas.ts"
import { PACKAGE, resolveConfig } from "./config.ts"
import { formatInit, initCommand, initHome } from "./init.ts"
import { makeRouter, REF, type Job } from "./routing.ts"
import { complexityTool, sizeTool } from "./sizing.ts"
import { exists, findHome, openStore, real } from "./state.ts"
import { statusTool } from "./status.ts"
import { titleFromBrief, upsertTask } from "./tasks.ts"
import { worktreeRemoveTool, worktreeTool } from "./worktrees.ts"

// `git push`, allowing for git's own options before the subcommand (git -C dir push), but not `git stash push`.
const PUSH = /(?:^|[\s;&|(])git(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+push(?:\s|$)/

export default Plugin.define({
  id: PACKAGE.name,
  async setup(ctx) {
    const cfg = resolveConfig(ctx.options)
    // A session moved into a sub-repo worktree is served by a second instance of this plugin, located there.
    // Both instances register the agents and the guards; only the one in the home repo routes delegations.
    const { here, home } = await findHome(ctx.location.directory, cfg)
    const atHome = home === here
    const store = home ? openStore(home) : undefined
    const pending = new Map<string, Job>()
    const jobs = new Map<string, Job | undefined>()

    if (cfg.agents)
      await ctx.agent.transform((editor) => {
        for (const spec of agentSpecs(cfg))
          editor.update(spec.id, (agent) => {
            agent.description = spec.description
            agent.mode = spec.mode
            agent.system = spec.prompt
            agent.permissions = [...agent.permissions, ...spec.permissions]
          })
      })

    // The job of a child session this plugin started, from memory or from the routing log.
    const jobOf = async (sessionID: string) => {
      if (!store) return undefined
      if (!jobs.has(sessionID)) {
        const found = (await store.log()).reverse().find((e) => e.event === "child" && e.child === sessionID)
        jobs.set(sessionID, found as Job | undefined)
      }
      return jobs.get(sessionID)
    }

    if (store && atHome) {
      await ctx.tool.transform((editor) => {
        if (cfg.sizing) editor.add(sizeTool(cfg, store))
        if (cfg.complexity) editor.add(complexityTool(cfg, store))
        if (cfg.worktrees) {
          editor.add(worktreeTool(cfg, store))
          editor.add(worktreeRemoveTool(cfg, store))
        }
        if (cfg.status) editor.add(statusTool(cfg, store))
        if (cfg.areas) editor.add(indexTool(cfg, store))
      })

      if (cfg.init)
        await ctx.command.transform((editor) => {
          editor.add(initCommand(store, async (sessionID, text) => {
            await ctx.session.synthetic({ sessionID, text })
          }, cfg))
        })

      // A new child's first prompt carries the reference the router put there. This runs before the child's first
      // model request, so a child moved here starts with its worktree's AGENTS.md and skills.
      await ctx.session.hook("prompt", async (event) => {
        const ref = REF.exec(JSON.stringify(event.prompt))?.[1]
        const job = ref ? pending.get(ref) : undefined
        if (!ref || !job) return
        pending.delete(ref)
        let dir = here
        let error: string | undefined
        if (job.worktree) {
          error = await ctx.session.move({ sessionID: event.sessionID, directory: job.worktree }).then(() => undefined, (e) => String(e))
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          if (info) dir = await real(info.location.directory)
        }
        jobs.set(event.sessionID, job)
        await store.record({ event: "child", child: event.sessionID, ...job, dir, moved: job.worktree ? dir === job.worktree : undefined, error })
        if (cfg.tasks) {
          await upsertTask(store, job.task, {
            status: job.label === "review" ? "in-review" : "running",
            worktree: job.worktree,
            session: event.sessionID,
            title: await titleFromBrief(store, job.task),
          })
        }
      })
    }

    const route = store && atHome ? makeRouter(cfg, store, async () => (await ctx.model.list()).data, pending) : undefined

    await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool === "shell" && PUSH.test(String((event.input as { command?: unknown }).command ?? ""))) {
        const command = String((event.input as { command?: unknown }).command ?? "")
        if (cfg.push === "deny")
          throw new Error("Pushing is left to the user. Say which branch is ready to push instead.")
        if (cfg.push === "ask") {
          await ctx.permission.assert({
            sessionID: event.sessionID,
            agent: event.agent,
            action: "shell",
            resources: [command],
            save: ["git push *"],
            metadata: { reason: "Pushing leaves the machine. Approve only if this branch should go to the remote." },
            source: { type: "tool", messageID: event.messageID, id: event.id },
          })
        }
      }
      if (cfg.worktrees) {
        // A child bound to a worktree does nothing anywhere else: not before it is moved, and not if it moves away.
        const job = await jobOf(event.sessionID)
        if (job?.worktree && job.worktree !== here && event.tool !== "opencode_session_move")
          throw new Error(`This session must work in ${job.worktree}, not ${here}. Call opencode_session_move with that directory, then continue.`)
        if (atHome && event.tool === "opencode_worktree_create")
          throw new Error("From the home repo this tool makes a worktree of the home repo itself. For a sub-repo, call task_worktree with the task id and the sub-repo.")
      }
      if (route && event.tool === "subagent") await route(event)
    })

    // When a child finishes, record where it actually ran and whether it left its report.
    if (store)
      await ctx.session.hook("experimental.idle", async (event) => {
        const job = await jobOf(event.sessionID)
        if (!job) return
        const report = job.report ? await exists(job.report) : undefined
        await store.record({
          event: "ran", child: event.sessionID, task: job.task, label: job.label, dir: here,
          worktree: job.worktree, mismatch: job.worktree ? job.worktree !== here : undefined,
          report,
        })
        if (cfg.tasks && atHome) {
          const text = job.report && report ? await readFile(job.report, "utf8").catch(() => "") : ""
          const claimed = /\bstatus\s*:\s*(done|blocked|needs-decision)\b/i.exec(text)?.[1]?.toLowerCase()
          const status =
            job.label === "review" ? "in-review"
            : claimed === "blocked" ? "blocked"
            : claimed === "needs-decision" ? "needs-decision"
            : claimed === "done" ? "done"
            : "running"
          await upsertTask(store, job.task, { status, session: event.sessionID, worktree: job.worktree })
        }
      })
  },
})

// Re-exported for the stub-host tests that drive init without a slash command.
export { formatInit, initHome }
export { loadAreas, parsePointerLine, ensureClone } from "./areas.ts"
