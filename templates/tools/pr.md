Open a ready-for-review pull request for a finished task. Gates on review, findings and verify when required, then pushes the task branch (never force, never main or master). Only this tool may push; `prPush` (ask, allow or deny) controls it.
- Host: asks gh, az and glab which can see the remote and creates with the one that answers. When none answers, it returns the body and a create link where the host is known.
- Draft is off unless `pr.draft` is true; pass `ready` to open as ready anyway.
- Pass `dryRun` to print the body and commands without pushing or creating; it needs no session.
- With `prPush: ask`, the tool takes the session from the caller, an explicit `session`, or the task's bound session.
- A task in needs-decision: call `task_status` to apply the finished review, then call again.
- Ask the user before you pass `force`.
