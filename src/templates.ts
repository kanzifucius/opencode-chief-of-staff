import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const cache = new Map<string, string>()

// Declared placeholders for every file under templates/. The placeholder test compares this list with the files.
export const TEMPLATE_VARS = {
  "handoff/ac.md": ["ac"],
  "handoff/brief.md": ["path"],
  "handoff/gather.md": ["paths"],
  "handoff/map.md": ["cap", "name", "path", "wiki"],
  "handoff/maps.md": ["maps"],
  "handoff/phase.md": ["index", "name"],
  "handoff/prototype-task.md": ["prototypeOf"],
  "handoff/prototype.md": ["verdict"],
  "handoff/report.md": ["replyLines", "report"],
  "handoff/review-reply.md": ["replyLines"],
  "handoff/seams.md": ["seams"],
  "handoff/session.md": ["path", "task"],
  "handoff/size.md": ["task"],
  "handoff/test-first.md": [],
  "handoff/worktree.md": ["branch", "path"],
  "init/agents-layout.md": ["stateDir", "wikiPath"],
  "init/agents-local-home.md": ["home", "stateDir"],
  "init/agents-local.md": ["where"],
  "init/area.md": [],
  "init/areas-pointers.md": ["areaRoot"],
  "init/legacy-brief.md": [],
  "init/session-brief.md": [],
  "init/wiki-index.md": [],
  "prompts/chief/axes-row.md": [],
  "prompts/chief/brief-format.md": ["doneWhen", "replyLines", "state"],
  "prompts/chief/brief.md": ["state"],
  "prompts/chief/bug-loop.md": [],
  "prompts/chief/close-wiki-off.md": [],
  "prompts/chief/close-wiki.md": ["wikiPath"],
  "prompts/chief/close.md": ["closeWiki"],
  "prompts/chief/delegating.md": ["axesRow", "customBlock", "implLabels", "label", "mapHint", "modelRule", "passHint", "steps"],
  "prompts/chief/findings-axes.md": [],
  "prompts/chief/findings.md": [],
  "prompts/chief/frontier.md": [],
  "prompts/chief/gather.md": [],
  "prompts/chief/grill.md": [],
  "prompts/chief/map-hint.md": [],
  "prompts/chief/map.md": ["mapMaxLines", "wikiPath"],
  "prompts/chief/name-briefs.md": ["state"],
  "prompts/chief/name-bug.md": [],
  "prompts/chief/name-end.md": [],
  "prompts/chief/name-migrate.md": ["state"],
  "prompts/chief/name-rest.md": [],
  "prompts/chief/name-seams.md": [],
  "prompts/chief/name.md": [],
  "prompts/chief/orient.md": ["areaRoot"],
  "prompts/chief/pass-hint.md": [],
  "prompts/chief/pr.md": [],
  "prompts/chief/push-ask.md": [],
  "prompts/chief/push-deny.md": [],
  "prompts/chief/rate-prototype.md": [],
  "prompts/chief/review-axes-profile.md": [],
  "prompts/chief/review-profile.md": [],
  "prompts/chief/role.md": [],
  "prompts/chief/scout-evidence.md": [],
  "prompts/chief/send-profile-end.md": [],
  "prompts/chief/send-profile-phases.md": [],
  "prompts/chief/send-profile-worktree.md": [],
  "prompts/chief/send-profile.md": [],
  "prompts/chief/session-brief.md": ["state"],
  "prompts/chief/session-close-retro.md": [],
  "prompts/chief/session-close.md": [],
  "prompts/chief/size.md": [],
  "prompts/chief/spec-grill.md": [],
  "prompts/chief/spec.md": [],
  "prompts/chief/state-areas.md": ["areaRoot", "state", "wikiPath"],
  "prompts/chief/state-plain.md": ["state", "wikiPath"],
  "prompts/chief/status.md": ["state"],
  "prompts/chief/tickets.md": [],
  "prompts/chief/verify-profile.md": [],
  "prompts/chief/verify-seams-profile.md": [],
  "prompts/chief/worktree-clone.md": [],
  "prompts/chief/worktree-install.md": [],
  "prompts/chief/worktree-remove.md": [],
  "prompts/chief/worktree.md": [],
  "prompts/pr-creator/body.md": [],
  "prompts/pr-creator/call.md": [],
  "prompts/pr-creator/open.md": [],
  "prompts/pr-creator/push.md": [],
  "prompts/pr-creator/reply.md": ["replyLines"],
  "prompts/pr-creator/sections.md": [],
  "prompts/pr-creator/worktree.md": [],
  "prompts/review/spec-ac.md": ["ac"],
  "prompts/review/spec-done.md": ["doneWhen"],
  "prompts/review/spec-goal.md": ["goal"],
  "prompts/review/spec-report.md": ["report"],
  "prompts/review/spec-scope.md": ["scope"],
  "prompts/review/spec-seams.md": ["seams"],
  "prompts/review/spec.md": ["baseCommit"],
  "prompts/review/standards-files.md": ["files"],
  "prompts/review/standards-none.md": [],
  "prompts/review/standards.md": ["baseCommit", "report", "smells", "standards"],
  "prompts/reviewer/axes.md": [],
  "prompts/reviewer/axis-report.md": [],
  "prompts/reviewer/intro.md": [],
  "prompts/reviewer/reply.md": ["replyLines"],
  "prompts/reviewer/seams.md": [],
  "prompts/reviewer/single.md": [],
  "prompts/reviewer/worktree.md": [],
  "prompts/scout/body.md": ["mapMaxLines", "orient", "wiki"],
  "prompts/scout/orient-areas.md": ["areaRoot"],
  "prompts/scout/orient-plain.md": [],
  "prompts/worker/brief.md": [],
  "prompts/worker/checks.md": [],
  "prompts/worker/plain.md": [],
  "prompts/worker/prototype.md": [],
  "prompts/worker/push-ask.md": [],
  "prompts/worker/push-deny.md": [],
  "prompts/worker/report.md": ["replyLines"],
  "prompts/worker/seams.md": [],
  "prompts/worker/worktree.md": [],
  "tools/brief-close-force-retro.md": [],
  "tools/brief-close-force.md": [],
  "tools/brief-close-retro.md": ["stateDir"],
  "tools/brief-close-session.md": [],
  "tools/brief-close.md": ["stateDir"],
  "tools/brief-decide-answer.md": [],
  "tools/brief-decide-date.md": [],
  "tools/brief-decide-question.md": [],
  "tools/brief-decide.md": [],
  "tools/brief-ensure-session.md": [],
  "tools/brief-ensure-slug.md": [],
  "tools/brief-ensure-title.md": [],
  "tools/brief-ensure.md": ["stateDir"],
  "tools/brief-grill-reason.md": [],
  "tools/brief-grill-status.md": [],
  "tools/brief-grill.md": [],
  "tools/brief-migrate-cleanup.md": [],
  "tools/brief-migrate-title.md": [],
  "tools/brief-migrate.md": ["stateDir"],
  "tools/brief-resume-slug.md": [],
  "tools/brief-resume.md": [],
  "tools/brief-retro-none.md": [],
  "tools/brief-retro-proposal.md": [],
  "tools/brief-retro-reason.md": [],
  "tools/brief-retro.md": [],
  "tools/brief-session.md": [],
  "tools/bug-command.md": [],
  "tools/bug-task.md": [],
  "tools/bug.md": ["stateDir"],
  "tools/close-force.md": [],
  "tools/close-outcome.md": [],
  "tools/close-seams.md": [],
  "tools/close-wiki-off.md": [],
  "tools/close-wiki.md": ["wikiPath"],
  "tools/close.md": ["red", "wiki"],
  "tools/complexity-cause.md": [],
  "tools/complexity-choice.md": [],
  "tools/complexity-files.md": [],
  "tools/complexity.md": [],
  "tools/findings-axes.md": [],
  "tools/findings-axis.md": [],
  "tools/findings-citations.md": [],
  "tools/findings-value.md": [],
  "tools/findings.md": [],
  "tools/index-area.md": [],
  "tools/index-repo.md": [],
  "tools/index.md": [],
  "tools/map-content.md": ["cap"],
  "tools/map-repo.md": [],
  "tools/map.md": ["cap", "wiki"],
  "tools/open-ac.md": [],
  "tools/open-bind.md": [],
  "tools/open-blocked-by.md": [],
  "tools/open-bug.md": [],
  "tools/open-done-when.md": ["doneWhen"],
  "tools/open-end.md": [],
  "tools/open-grill.md": [],
  "tools/open-kind.md": [],
  "tools/open-seams.md": [],
  "tools/open-session.md": [],
  "tools/open-spec.md": [],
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
  "tools/prototype-implements.md": [],
  "tools/prototype-other.md": [],
  "tools/prototype-question.md": [],
  "tools/prototype-task.md": [],
  "tools/prototype-verdict.md": [],
  "tools/prototype.md": ["stateDir"],
  "tools/seams-task.md": [],
  "tools/seams-value.md": [],
  "tools/seams.md": ["stateDir"],
  "tools/session.md": [],
  "tools/size-paths.md": [],
  "tools/size.md": [],
  "tools/spec-implementation.md": [],
  "tools/spec-out.md": [],
  "tools/spec-problem.md": [],
  "tools/spec-seams.md": [],
  "tools/spec-solution.md": [],
  "tools/spec-testing.md": [],
  "tools/spec.md": ["stateDir"],
  "tools/stakes-value.md": [],
  "tools/stakes.md": [],
  "tools/status-areas.md": [],
  "tools/status-base.md": ["statusBase"],
  "tools/status-task.md": [],
  "tools/status.md": ["tasksPath"],
  "tools/task-id.md": [],
  "tools/tickets-approve.md": [],
  "tools/tickets-blocked.md": [],
  "tools/tickets-delivers.md": [],
  "tools/tickets-list.md": [],
  "tools/tickets-title.md": [],
  "tools/tickets.md": [],
  "tools/verify-task.md": [],
  "tools/verify.md": [],
  "tools/worktree-base.md": [],
  "tools/worktree-branch.md": ["branch"],
  "tools/worktree-clone.md": [],
  "tools/worktree-git.md": [],
  "tools/worktree-install.md": [],
  "tools/worktree-path.md": [],
  "tools/worktree-remove.md": [],
  "tools/worktree-repo.md": ["roots"],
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
