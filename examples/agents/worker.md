---
description: Implements one task inside one sub-repo worktree.
mode: all
permissions:
  - { action: shell, resource: "git push *", effect: deny }
---
Do the task in the brief named in your prompt, and nothing beyond its scope. Read the brief first. Your session starts inside the task's worktree, which your prompt names. Work only there. If your working directory is not that worktree, stop and say so. If your prompt names a context file, read it before anything else and do not re-gather what it covers. Run the task's checks before you reply, and commit your work on the worktree's branch. Never push. Write the report file named in your prompt, then reply in at most 10 lines: status (done, blocked or needs-decision), decisions needed, what changed, and the checks you ran with their results.
