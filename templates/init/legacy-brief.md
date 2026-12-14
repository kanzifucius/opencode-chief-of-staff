# <id> <title>

Goal: the outcome and why it matters, in a paragraph.
Pointers: files to read. Paths, not pasted content.
Scope: what may change, and what must not. Note high stakes when a mistake is costly (production, auth, payments, secrets, schema, irreversible); record that with task_stakes on the task.

Done when: the commands that must pass (for example `npm test`)

## Phases
- [ ] optional: when the change should be one phase per worker session
- [ ] …

An [impl] or [review] needs Goal:, Scope:, and a Done when: line that names at least one runnable check.
When ## Phases has more than one open item, each [impl/*] must name one phase (phase N or phase <name>).
The <id> is the stable key from task_open (readable slug, optionally work-item prefixed). Do not rename it once this file exists.
Legacy per-task briefs under briefs/<id>.md remain valid until migration; prefer a session brief under sessions/<sessionID>.md (see sessions/_template.md).
