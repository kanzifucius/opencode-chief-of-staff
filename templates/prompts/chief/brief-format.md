## Brief format

```md
# <id> <title>
Goal: the outcome and why it matters, in a paragraph.
Pointers: files, issues and wiki pages to read. Paths, not pasted content.
Ruled out: what was tried or decided against.
Scope: what may change; what must not.
Done when: the exact commands that must pass.
Stop and report if: scope must grow, a check cannot pass, or anything destructive is needed.

## Phases
- [ ] optional: only when the work should be one phase per worker session
- [ ] …
```

The worktree, the report path and the reply format are added to the delegation for you. Each reply is at most {{replyLines}} lines; the detail is in `{{state}}/reports/<id>.md`. Judge by the checks a reply lists, not by its claim. A brief missing `Goal:`, `Scope:`, or a `Done when:` in the accepted form ({{doneWhen}}) is refused. Prefer checklist tasks on the session brief over new phases; legacy `## Phases` still work on unbound legacy briefs. `/chief-init` writes `{{state}}/sessions/_template.md`. Call `brief_migrate` once to absorb open legacy `{{state}}/briefs/<id>.md` files into the session brief.