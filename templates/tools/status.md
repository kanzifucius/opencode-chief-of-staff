Refresh each task's status from git and from its report. Writes the task record under {{tasksPath}}/ and prints one line per task: id, title, status, agent, session_key, session path and `pr_url` when set. Decisions first.
- Pass a task id for one task; omit it for every recorded worktree and task file. Closed tasks are absent.
- Pass `blockedBy` (task ids; empty clears) with `task` to replace that open task's blockers. Blockers must be on the same session and acyclic. A blocker closed completed, or superseded with a merged pull request, counts as done.
