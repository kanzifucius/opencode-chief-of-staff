from pathlib import Path
root = Path(__file__).parent
groups = 'persistence workflow-architecture completion-and-review recovery-and-history planning-and-coordination cost-and-routing configuration tui knowledge testing'.split()
data = '''Filesystem errors|0S|-|store/tasks.ts|Only missing optional records are absent; surface other failures with path context; test unreadable directories
Atomic persistence|0M|1|store|Replace via sibling temporary files; preserve old contents on failure; clean up temporary files and test concurrent readers
Concurrent task mutations|0L|2|store/tasks.ts hooks/idle.ts|Read latest state inside a cross-instance per-task mutation; bound waits and recover after errors; preserve concurrent unrelated changes
Task ID allocation|0S|3|tools/open.ts|Reserve and create together; parallel IDs are unique; handle duplicate requests and failed reservations
Parallel review completion|0M|3|hooks/idle.ts policy/review.ts|Aggregate both axes inside the mutation; test simultaneous and reversed completion; duplicate events preserve progress
Concurrent spend accounting|0S|3|store/cost.ts hooks/idle.ts|Merge latest spend by session; replace cumulative observations without double counting; preserve missing observations
Checklist regeneration|1M|3|store/session-tools.ts store/tasks.ts|Coordinate writes per brief against latest tasks; preserve manual text and all entries; repeated sync is stable without recursion
Terminal task records|0M|2|tools/close.ts store|Archive ID title session time revision review and spend; distinguish completed cancelled abandoned and superseded; expose history outside active board
Dependency resolution|0M|1,8|store/tasks.ts tools/open.ts|Distinguish satisfied pending missing and abandoned; explain legacy missing records; tools and board agree
Resumable task closure|0L|3,8|tools/close.ts|Persist validated archive wiki worktree checklist and cleanup stages; interrupt and retry each without duplicate wiki entries; preserve worktree checks and outcome
Typed identifiers|1S|-|store routing|Parse branded task session brief run worktree and delegation IDs at boundaries; type-check representative mixups; preserve serialisation
Task repository|1M|3|store/tasks.ts|Expose get list create update archive behind a typed interface; exercise Markdown and memory adapters; retain coordinated writes
Task Markdown codec|1M|12|store/tasks.ts|Extract parse and render from domain types status and dependencies; round-trip legacy fixtures; keep domain independent of filesystem
Durable run records|1L|11,12|routing/router.ts hooks/idle.ts|Persist run task sessions agent requested and actual model timestamps outcome report and spend; retain retries and parallel runs independently; identify interrupted and duplicate events
Task lifecycle|1M|13|store/tasks.ts policy|Characterise current statuses and requireReview behaviour; define pure transitions for opening delegation completion review changes decisions and closure; document invalid transitions
Independent state dimensions|1L|15|store/tasks.ts tui/board.ts|Separate execution assurance delivery and intervention; derive one display status; preserve legacy records and prior execution while awaiting decisions
Workflow engine|1L|15,16|policy|Implement deterministic transition of task event and policy; return state effects reasons and actionable refusals; test without host or filesystem
Run completion service|1L|14,17|hooks/idle.ts|Extract completeRun from host collection; preserve spend model certification and review on duplicate events; continue from committed state
Application operations|1L|17|tools routing|Share typed open delegate and close operations across adapters; separate formatting; test equivalent command and tool decisions
Plugin composition|2M|18,19|index.ts|Separate services agents tools commands and hook registration; test home versus worktree order; document runtime ownership
Report status parsing|0S|-|store/tasks.ts|Recognise explicit legacy declarations outside quotes and fences; handle conflicting and missing declarations; test examples cannot override real status
Structured result submission|1L|14,17,21|tools hooks/idle.ts|Validate task_submit status summary evidence changed files and issues by run; define duplicate handling; retain Markdown and legacy path
Review verdicts|1M|14,22|policy/review.ts hooks/idle.ts|Track pending running passed changes requested inconclusive and failed independently per axis; missing output cannot pass; surface requested changes
Revision bound reviews|1M|23|policy/review.ts store/worktrees.ts|Record reviewed revision including dirty changes; explain invalidation after edits; retain unchanged reviews
Review findings|1M|23|policy/review.ts|Track stable IDs severity category location description and resolution; block unresolved mandatory findings; record reasons for exceptions
Completion evidence|1M|22|policy|Associate tests types criteria reviews revisions and manual confirmations with task and run; distinguish reported versus observed; explain missing and failed checks
Task specific completion policies|1M|26|policy config|Define configurable checks for implementation bugs research docs design and review; distinguish low and high impact; explain missing requirements
Acceptance traceability|2M|26|tools/open.ts store/tasks.ts|Link stable criterion IDs to independent evidence; identify pending criteria; handle edits and legacy text
Completion readiness|2M|27,28|tools/close.ts index.ts|Add read-only /chief-check for active and archived tasks; reuse close policy; show evidence reviews findings and next action
Workflow history|1L|14,17|store policy|Append timestamped event ID actor task run and reasons for lifecycle routing and review; identify duplicates and tolerate interruption; configure retention
Task history command|2S|30|index.ts tools|Add /chief-history for active and archived tasks; distinguish attempts chronologically; filter or limit long histories
Task explanations|1M|17|policy routing|Add /chief-explain showing blockers review rules and routing profile facts; recommend a next action
Project reconciliation|1L|8,14|store|Compare runs tasks worktrees reports closures dependencies and checklists read-only; categorise inconsistencies with remedies; avoid misclassifying live work
Chief doctor|1M|33|index.ts tools|Add /chief-doctor grouped by urgency; show concise healthy result or recovery actions; default to read-only
Chief resume|1L|33,34|store/session-tools.ts index.ts|Reconstruct goal completed and interrupted attempts decisions and ready work across sessions; recommend continuation without repeating completed work
Recovery operations|2M|34,35|store tools|Offer targeted checklist rebuild closure resume worktree reassociation orphan resolution and dependency reconciliation; test idempotency and preservation of work; summarise each action
Execution plans|1L|9,15|store/tasks.ts policy|Derive plan from goal and graph without execution; distinguish ready running waiting and completed groups; report invalid edges
Dependency graph|2M|37|index.ts tui|Render /chief-plan in terminal with parallel and completed edges; filter by session or task
Critical path|2M|37|policy|Compute longest remaining weighted chain; recalculate after completion; distinguish missing estimates from measured duration
Task scope|1M|12|tools/open.ts routing/notes.ts|Declare and edit expected files modules contracts and repositories; include in handoff; support absent legacy scope
Parallel scope overlap|2M|37,40|routing/gates.ts|Compare files modules and contracts before delegation; name conflicts and suggest sequencing or shared prerequisite; allow intentional overlap
Decision inbox|1L|14,17|store index.ts|Persist question context options recommendation consequences affected tasks and resolution; expose /decisions across sessions; consolidate duplicates
Decision resolution|1M|42|index.ts routing/notes.ts|Persist /decide selection and history; recalculate affected tasks without clearing unrelated blockers; include decisions in handoffs
Bounded scheduling|2L|37,41,42|routing|Select ready non-conflicting tasks within availability and concurrency limits; prevent duplicate scheduling; explain choices and make automation configurable
Resource budgets|1M|6,14|config store/cost.ts|Group optional session task concurrency and attempt limits; derive spend from runs with unknown distinct from zero; preserve defaults
Budget enforcement|1M|45|routing/gates.ts|Notify ask or pause new delegation at configured limits; distinguish in-flight and final costs; record reasons and overrides
Stalled progress|1M|14,26|policy/continuation.ts|Compare changes verification findings criteria and blockers across attempts; reset on progress; configure thresholds and explain stalls
Progressive escalation|2M|47|policy/continuation.ts routing|Recommend context approach agent or human escalation; respect profiles and budgets; record reasons and bound retries
Model outcome statistics|2M|14,23,30|store/cost.ts config/model-cert.ts|Group completion first-pass rework duration spend and cost per success by actual model role category complexity; show requested model sample size failures abandonment and missing data
Routing recommendations|3M|49|routing index.ts|Add advisory /chief-routing-insights comparing similar work; show evidence and small sample caveats; preserve user profile control
Workflow presets|1L|-|config/resolve.ts init/wizard.ts|Offer lightweight standard rigorous presets through workflow.preset and wizard; explicit flags win; test legacy precedence and document effective values
Effective configuration|2M|51|config/resolve.ts index.ts|Add /chief-config grouped by capability and active profile; show defaults preset overrides ignored and deprecated keys; match runtime
Simplified initialisation|2M|51|init|Offer home preset profile preview and initialise path; preserve existing settings and advanced choices; show first task example
Proportional workflow|1M|27,51|policy tools/sizing.ts|Scale planning specifications worktrees and assurance to impact; explain requirements; allow rigorous override for small tasks
Workflow read model|1L|12,16|tui.ts tui/board.ts store|Share status progress blockers reviews decisions spend and agents across UI and commands; test consistent snapshots without repeated reads; assess plugin RPC
Attention board|2L|42,55|tui/board.ts|Prioritise decisions and blockers above active ready waiting and completed tasks; show progress resources activity and dependencies; test narrow keyboards and layouts
Task detail view|2M|29,31,55|tui/board.ts|Drill into objective criteria attempts model verdicts evidence spend history and next action; separate historical state; navigate long content
Session performance summary|2M|45,49,55|tui index.ts|Show completion utilisation spend rework first-pass reviews and decisions in command and TUI; define metrics missing data and session versus project totals
Knowledge records|2M|8|store tools/close.ts|Store Markdown decisions conventions architecture and lessons with origin scope status and task links; identify superseded records; support existing wiki
Knowledge retrieval|2L|40,59|routing/notes.ts policy|Select relevant records deterministically by repository module scope category and decisions; explain matches; bound context and exclude unrelated history
Retrospective lessons|3M|59|store/session-close.ts|Propose reusable lessons with supporting tasks; consolidate similar proposals; allow review before adoption and retirement
CI type checking|1S|-|index.ts hooks/idle.ts|Run npm run typecheck in normal PR CI; resolve baseline errors; replace unnecessary any at representative host boundaries using SDK or narrow interfaces
Regression infrastructure|0L|-|../test/harness.mjs store|Build deterministic independent stores and interruption fixtures without sleeps; cover lifecycle concurrent updates reviews checklist and duplicate completion; expand with fixes without committing red tests
Domain property tests|2M|15,17|policy store/tasks.ts|Generate reproducible graphs and events without host; check cycles invalid transitions duplicate spend closure and stale reviews where supported; bound CI runtime
OpenCode integration tests|1L|62|index.ts tui.ts ../test|Exercise packaged plugin registration agents tools sessions worktrees and feasible TUI against real supported runtime; document versions; avoid paid calls in ordinary CI'''.splitlines()
order=[[62,63,1,2,3,4,5,6,7,21,8,9,10],list(range(11,21))+[64,65],list(range(22,30)),list(range(30,37)),[51,52,53,54,42,43,55,56,57],[37,38,39,40,41,44,45,46,47,48],[49,50,58,59,60,61]]
assert sorted(sum(order,[]))==list(range(1,66)) and len(data)==65
def save(path,text):
    p=root/path
    p.parent.mkdir(exist_ok=True,parents=True)
    if not p.exists(): p.write_text(text+'\n')
links={}
for i,row in enumerate(data,1):
    title,size,deps,files,checks=row.split('|')
    g=sum(i>x for x in [10,20,29,36,44,50,54,58,61])
    key=f'COS-{i:03}'
    path=f'{g+1:02}-{groups[g]}/{key}-{title.lower().replace(" ","-")}.md'
    links[i]=f'[{key} — {title}]({path})'
    needs='None' if deps=='-' else ', '.join(f'COS-{int(x):03}' for x in deps.split(','))
    scope=', '.join('`'+('src/'+x if not x.startswith('../') else x[3:])+'`' for x in files.split())
    actions=checks.split('; ')
    save(path,f'# {key} — {title}\n\nStatus: Ready for triage · P{size[0]} · {size[1]}\n\nDepends on: {needs}\n\n## Scope and approach\n\n{actions[0]}. Start in {scope}. Verify the current behaviour before changing it.\n\n## Acceptance criteria\n\n'+'\n'.join('- [ ] '+a[0].upper()+a[1:] for a in actions)+'\n\n## Verification and handoff\n\n- [ ] Exercise the criteria above with representative fixtures.\n- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).\n\n## Implementation notes\n\nRecord findings, changes, test results and blockers here.')
body='\n\n'.join(f'## Milestone {m}\n\n'+'\n'.join('- [ ] '+links[i] for i in batch) for m,batch in enumerate(order,1))
save('PROGRESS.md','# Progress\n\n'+body)
save('EXECUTION-ORDER.md','# Suggested sequence\n\n'+body.replace('- [ ] ','1. '))
