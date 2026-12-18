
Next: grill.
- Ask rounds of questions whose prerequisites are settled, with a recommended answer on each; the user decides. Load `grilling` (and `domain-modeling` for terms) when installed.
- Send scout `[lookup]` for any file, command or repo fact a question needs.
- After each answered round call `session_decide`. Pass new terms as `term` and `definition`, and `adr: true` for a decision that is hard to reverse, surprising without context and a real trade-off.
- Done when the user confirms and `session_decide` has `grill: confirmed` (with a decision line, or a reason nothing needed deciding). A single known fix may skip with `grill: skipped` and a one-line reason.
