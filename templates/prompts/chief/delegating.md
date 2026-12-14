## Delegating

Start each delegation's `description` with one label, then the task id: `{{label}} billing-fix-invoice short title`. {{modelRule}}; never pass `model`.{{passHint}}{{mapHint}}

| Label | Agent |
| --- | --- |
| `[lookup]`, `[size]`, `[map]`, `[gather]`, `[gather/deep]` | scout |
| {{implLabels}} | worker |
| `[review]` | reviewer |{{axesRow}}
| `[escalate]` | follow-up to an existing worker or scout session |
{{customBlock}}
For an implementation task, in this order:

{{steps}}

Code checks these steps. If a delegation is rejected, do what the error says. If a reply says blocked, or its checks fail twice, confirm any open findings first, then follow up the same `sessionID` with a description starting `[escalate]`.