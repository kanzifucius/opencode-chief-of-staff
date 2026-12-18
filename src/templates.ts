import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const cache = new Map<string, string>()

// Declared placeholders for every file under templates/. The placeholder test compares this list with the files.
export const TEMPLATE_VARS = {
  "handoff/ac.md": ["ac"],
  "handoff/bug.md": [],
  "handoff/map.md": ["cap", "name", "path", "wiki"],
  "handoff/report.md": ["replyLines", "report"],
  "handoff/review-reply.md": ["replyLines"],
  "handoff/re-review.md": ["last", "head", "commits", "findings"],
  "handoff/seams.md": ["seams"],
  "handoff/session.md": ["path", "task"],
  "handoff/worktree.md": ["branch", "path"],
  "init/agents-layout.md": ["stateDir", "wikiPath", "worktreeRoot"],
  "init/area.md": [],
  "init/areas-pointers.md": ["areaRoot"],
  "init/session-spec.md": [],
  "tools/session-start-problem.md": [],
  "tools/session-start-solution.md": [],
  "init/wiki-index.md": [],
  "prompts/review/spec-ac.md": ["ac"],
  "prompts/review/spec-done.md": ["doneWhen"],
  "prompts/review/spec-problem.md": ["problem"],
  "prompts/review/spec-report.md": ["report"],
  "prompts/review/spec-solution.md": ["solution"],
  "prompts/review/spec-seams.md": ["seams"],
  "prompts/review/spec.md": ["baseCommit"],
  "prompts/review/standards-files.md": ["files"],
  "prompts/review/standards-none.md": [],
  "prompts/review/standards.md": ["baseCommit", "report", "smells", "standards"],
  "stages/close.md": [],
  "stages/grill.md": [],
  "stages/implement.md": [],
  "stages/pr.md": [],
  "stages/review.md": [],
  "stages/tickets.md": [],
  "tools/session-close-force-retro.md": [],
  "tools/session-close-force.md": [],
  "tools/session-close-retro.md": ["stateDir"],
  "tools/session-close-retro-none.md": [],
  "tools/session-close-retro-proposal.md": [],
  "tools/session-close-session.md": [],
  "tools/session-close.md": ["stateDir"],
  "tools/session-decide-adr.md": [],
  "tools/session-decide-answer.md": [],
  "tools/session-decide-grill.md": [],
  "tools/session-decide-term.md": [],
  "tools/session-decide-reason.md": [],
  "tools/session-decide-date.md": [],
  "tools/session-decide-definition.md": [],
  "tools/session-decide-question.md": [],
  "tools/session-decide.md": [],
  "tools/session-start-resume.md": [],
  "tools/session-start-session.md": [],
  "tools/session-start-slug.md": [],
  "tools/session-start-title.md": [],
  "tools/session-start.md": ["stateDir"],
  "tools/session-key.md": [],
  "tools/audit-area.md": [],
  "tools/audit.md": [],
  "tools/clone-dry-run.md": [],
  "tools/clone-target.md": [],
  "tools/clone.md": [],
  "tools/close-force.md": [],
  "tools/close-outcome.md": [],
  "tools/close-worktree-only.md": [],
  "tools/close.md": [],
  "tools/findings-axis.md": [],
  "tools/findings-citations.md": [],
  "tools/findings-value.md": [],
  "tools/findings.md": [],
  "tools/review-skip-reason.md": [],
  "tools/review-skip.md": [],
  "tools/find-query.md": [],
  "tools/find.md": [],
  "tools/index-area.md": [],
  "tools/index-repo.md": [],
  "tools/index.md": [],
  "tools/map-content.md": ["cap"],
  "tools/map-repo.md": [],
  "tools/map.md": ["cap", "wiki"],
  "tools/open-ac.md": [],
  "tools/open-bind.md": [],
  "tools/open-blocked-by.md": [],
  "tools/open-done-when.md": ["doneWhen"],
  "tools/open-end.md": [],
  "tools/open-repo.md": [],
  "tools/open-grill.md": [],
  "tools/open-kind.md": [],
  "tools/open-seams.md": [],
  "tools/open-session.md": [],
  "tools/open-spec.md": [],
  "tools/open-stakes.md": [],
  "tools/open-task.md": [],
  "tools/open-title.md": [],
  "tools/open-work-item.md": [],
  "tools/open.md": ["stateDir"],
  "tools/pr-body.md": [],
  "tools/pr-dry-run.md": [],
  "tools/pr-force.md": [],
  "tools/pr-ready.md": [],
  "tools/pr-session.md": [],
  "tools/pr-task.md": [],
  "tools/pr-title.md": [],
  "tools/pr.md": [],
  "tools/session.md": [],
  "tools/spec-implementation.md": [],
  "tools/spec-out.md": [],
  "tools/spec-problem.md": [],
  "tools/spec-seams.md": [],
  "tools/spec-solution.md": [],
  "tools/spec-testing.md": [],
  "tools/spec.md": ["stateDir"],
  "tools/status-areas.md": [],
  "tools/status-base.md": ["statusBase"],
  "tools/status-task.md": [],
  "tools/status.md": ["tasksPath"],
  "tools/task-id.md": [],
  "tools/tickets-approve.md": [],
  "tools/tickets-blocked.md": [],
  "tools/tickets-ac.md": [],
  "tools/tickets-done-when.md": ["doneWhen"],
  "tools/tickets-list.md": [],
  "tools/tickets-title.md": [],
  "tools/tickets-what.md": [],
  "tools/tickets.md": [],
  "tools/verify-fresh.md": [],
  "tools/verify-task.md": [],
  "tools/verify.md": [],
  "tools/worktree-base.md": [],
  "tools/worktree-branch.md": ["branch"],
  "tools/worktree-clone.md": [],
  "tools/worktree-git.md": [],
  "tools/worktree-install.md": [],
  "tools/worktree-path.md": [],
  "tools/worktree-repo.md": [],
  "tools/worktree-run.md": [],
  "tools/worktree-worktrunk.md": [],
} as const

export type TemplateName = keyof typeof TEMPLATE_VARS
type TemplateVar<N extends TemplateName> = (typeof TEMPLATE_VARS)[N][number]
type TemplateVars<N extends TemplateName> = [TemplateVar<N>] extends [never]
  ? Record<string, never>
  : Record<TemplateVar<N>, string | number>

function templatePath(rel: string) {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates", rel)
}

// Read once. A missing file fails setup with the path, so a blank prompt cannot ship.
export function readTemplate(rel: string): string {
  const cached = cache.get(rel)
  if (cached !== undefined) return cached
  const file = templatePath(rel)
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    throw new Error(`Missing template ${file}`)
  }
  cache.set(rel, text)
  return text
}

export function fill<K extends string>(template: string, vars: Record<K, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_whole, key: string) => {
    if (!(key in vars)) throw new Error(`Missing placeholder {{${key}}}`)
    return String(vars[key as K])
  })
}

// Fill one declared template. A missing or extra key, or a leftover {{name}}, fails instead of shipping.
export function renderTemplate<N extends TemplateName>(rel: N, vars?: TemplateVars<N>): string {
  const declared = TEMPLATE_VARS[rel]
  const given = (vars ?? {}) as Record<string, string | number>
  for (const key of declared) {
    if (!(key in given)) throw new Error(`Missing placeholder {{${key}}}`)
  }
  for (const key of Object.keys(given)) {
    if (!(declared as readonly string[]).includes(key)) throw new Error(`Unexpected placeholder {{${key}}}`)
  }
  const filled = declared.length === 0 ? readTemplate(rel) : fill(readTemplate(rel), given)
  if (/\{\{\w+\}\}/.test(filled)) throw new Error(`Leftover placeholder in ${rel}`)
  return filled
}
