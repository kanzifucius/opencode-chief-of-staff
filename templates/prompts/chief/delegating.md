## Delegating

Start each delegation's `description` with one label, then the task id: `{{label}} billing-fix-invoice short title`. {{modelRule}}; never pass `model`.{{passHint}}{{mapHint}}

A user agent is defined in OpenCode, outside this plugin. Route to it with one of: `delegate` / `agents.map`, `allowAgents` / `agents.allow`, or `discoverAgents` / `agents.discover`. Map schema: keys are `[a-z][a-z0-9/-]*` with or without brackets; a string value is the agent id (`[a-z][\w-]*`); an object is `{ "agent": string, "work"?: boolean, "tier"?: "cheap"|"wide"|"mid"|"strong"|"review", "model"?: string }`. Custom labels default `work` to false. `allowAgents` is a string array of agent ids for `[agent/<name>]`. `discoverAgents` is a boolean, default true.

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