import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const cache = new Map<string, string>()

// Declared placeholders for every file under templates/. The placeholder test compares this list with the files.
export const TEMPLATE_VARS = {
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
  "prompts/chief/rate-size.md": [],
  "prompts/chief/rate.md": ["sizeHint"],
  "prompts/chief/review-axes-profile.md": [],
  "prompts/chief/review-axes-tiers.md": [],
  "prompts/chief/review-profile.md": [],
  "prompts/chief/review-tiers.md": [],
  "prompts/chief/role-self.md": [],
  "prompts/chief/role.md": [],
  "prompts/chief/scout-evidence.md": [],
  "prompts/chief/send-phases.md": [],
  "prompts/chief/send-profile-end.md": [],
  "prompts/chief/send-profile-phases.md": [],
  "prompts/chief/send-profile-worktree.md": [],
  "prompts/chief/send-profile.md": [],
  "prompts/chief/send-self-worktree.md": [],
  "prompts/chief/send-self.md": ["state"],
  "prompts/chief/send-worker-labels.md": [],
  "prompts/chief/send-worker-rated.md": [],
  "prompts/chief/send-worker-worktree.md": [],
  "prompts/chief/session-brief.md": ["state"],
  "prompts/chief/session-close-retro.md": [],
  "prompts/chief/session-close.md": [],
  "prompts/chief/size.md": [],
  "prompts/chief/spec-grill.md": [],
  "prompts/chief/spec.md": [],
  "prompts/chief/stakes-plain.md": [],
  "prompts/chief/stakes-router.md": [],
  "prompts/chief/state-areas.md": ["areaRoot", "state", "wikiPath"],
  "prompts/chief/state-plain.md": ["state", "wikiPath"],
  "prompts/chief/status.md": ["state"],
  "prompts/chief/tickets.md": [],
  "prompts/chief/verify-profile.md": [],
  "prompts/chief/verify-seams-profile.md": [],
  "prompts/chief/verify-seams-tiers.md": [],
  "prompts/chief/verify-tiers.md": [],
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
