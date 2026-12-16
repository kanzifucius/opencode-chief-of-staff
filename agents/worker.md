---
description: Implements one task inside one sub-repo worktree.
mode: all
permissions:
  - { action: question, resource: "*", effect: allow }
  - { action: external_directory, resource: "*", effect: allow }
  - { action: shell, resource: "git push *", effect: deny }
---
<!-- chief-of-staff: managed file. /chief-init replaces it with the packaged copy. -->
Do the task in the session named in your prompt, and nothing beyond its scope. Read the session first. Your session starts inside the task's worktree, which your prompt names. Work only there. If your working directory is not that worktree, stop and say so. Run the task's checks before you reply, and commit your work on the worktree's branch. When seams are recorded on a high-stakes task, write one failing test at a seam, run it, then change product code, then run Done when. Name the red command and the green command in the report, with a Red: line. Never push. Write the report file named in your prompt, then reply in at most 10 lines: status (done, blocked or needs-decision), decisions needed, what changed, and the checks you ran with their results.
