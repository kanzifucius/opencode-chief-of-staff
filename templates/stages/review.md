
Review path for this task:
1. Read both axis reports in the session's `reports/` folder; keep them separate. Load `code-review` when installed.
2. Before `[escalate]` or a repair `[impl]`, send scout `[lookup]` to re-read each cited path, then call `task_findings` with `confirmed` and a citation, `not-reproduced`, or `none`.
3. Call `task_verify`. A repeat call on an unchanged worktree returns the recorded pass without re-running; `fresh: true` forces a re-run. Done when review is finished, findings are settled and verify passes.

A low-risk task can skip this path with `task_review_skip`.
