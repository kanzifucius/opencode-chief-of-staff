---
title: "Model routing"
description: "Profile routing chooses the model for each delegation."
keywords: ["routing", "profile", "models", "verify"]
---

The chief starts a `subagent` description with a class label. Before the call runs, the router decides whether the call may proceed, which agent runs, and which model OpenCode should use. A `model` the caller passed is deleted. A follow-up that omits the label keeps the child's current model.

The plugin does not set the chief session model. Built-in agent specs set description, mode, prompt, and permissions. They do not set `model`.

## Profile routing

Profile routing is the only router. A saved `models.routing`, `models.tiers`, `features.chiefSelfImpl`, or `agents.map` `tier` warns once and is ignored.

The person names the starting profile in `models.profile` (default name `"balanced"`). `/profile` with no argument shows the active profile for this session. The reply lists the chief, scout, worker, reviewer, and prCreator models, and `models.profileOrder`. `/profile <name>` switches the active profile for this session only. Another chief session stays on `models.profile` until that session runs `/profile`. The choice is stored under the state folder as `profiles/<session-id>.json`. A missing or stale file falls back to `models.profile`. A task that has not yet recorded a route profile starts on the session profile. A task that already has a route profile keeps that cursor after `/profile`. When a failed verify still gates implement or escalate, `/profile <name>` also moves those tasks onto the new profile and clears that advance gate. A task label does not pick the profile. `/chief-explain <task-id>` prints the blockers, review rules, session profile, route profile, and next profile for that task, then recommends one next action. It reads the task record and does not write state. See [Commands](../reference/commands.md).

Each profile names four required models: `chief`, `scout`, `worker`, and `reviewer`. `prCreator` is optional. An omitted `prCreator` uses that profile's worker model. Refs are `provider/id` or `provider/id#variant`. A missing model or variant refuses the route. Profile routing does not drop `#variant` and send the base model.

| Label | Role model |
| --- | --- |
| `[lookup]`, `[size]`, `[map]`, `[gather]`, `[gather/deep]` | profile scout |
| `[impl]`, `[impl/low]`, `[impl/normal]`, `[impl/high]`, `[escalate]` | profile worker |
| `[review]`, `[review/standards]`, `[review/spec]` | profile reviewer |

Size still decides whether a heavy task gathers. A light task still refuses gather. Complexity and stakes do not choose the model. `task_complexity` and `task_stakes` tell the chief to send `[impl]`. They do not tell the chief to implement the task. The prompt still favours the worker for implementation, even though the chief has broad home-repo edit rights.

If the reviewer model is the same listed model as the worker, narration says independence is unverified. The route still runs.

The plugin checks the chief session model against the chief model of the profile this route uses. That profile is the session profile from `/profile`, or `models.profile` when the session has no override, unless the task already recorded a later route profile. A known mismatch on `[lookup]`, `[size]`, or `[map]` warns and the route continues. A known mismatch on any other label refuses the route. The message tells you to switch the session model or run `/profile`. The plugin does not switch the profile to match the session model. The person chose the profile. Changing it would also change the scout, worker, and reviewer models. A missing session model warns once and the route continues.

### Failed verify

`task_verify` records `fail`. The next new `[impl]` or `[escalate]` for that task uses the next name in `models.profileOrder` after the profile the task is on. A task with no recorded route profile starts from the session profile. A later implement stays on that profile until the next verify. A follow-up with no label keeps the child model. Send `[escalate]` with the existing `sessionID` to move that session. After the last profile has already failed, the next implement or escalate is refused and the chief is told to ask the user. Run `/profile <name>` to clear that gate and continue on the chosen profile.

### Close in profile mode

Every task needs a finished review and a passing `task_verify` before `task_close` or `task_pr`. On `task_pr`, force can skip a missing or failed verify, an unfinished review, pending findings, and a status that is not ready. Force cannot skip a dirty tree, a default-branch push, or a force-push. Ask the user before you pass force.

### Example profile config

```jsonc
"models": {
  "profile": "balanced",
  "profileOrder": ["economy", "balanced", "careful"],
  "profiles": {
    "economy": {
      "chief": "github-copilot/tier-mid",
      "scout": "github-copilot/tier-cheap",
      "worker": "github-copilot/tier-mid",
      "reviewer": "github-copilot/tier-strong",
      "prCreator": "github-copilot/tier-mid"
    },
    "balanced": {
      "chief": "github-copilot/tier-strong",
      "scout": "github-copilot/tier-cheap",
      "worker": "github-copilot/tier-mid",
      "reviewer": "github-copilot/tier-strong#high",
      "prCreator": "github-copilot/tier-mid"
    },
    "careful": {
      "chief": "github-copilot/tier-strong#high",
      "scout": "github-copilot/tier-mid",
      "worker": "github-copilot/tier-strong#high",
      "reviewer": "github-copilot/tier-strong",
      "prCreator": "github-copilot/tier-strong#high"
    }
  }
}
```

That example is the built-in profile set. Point each alias at a model you have. With `models.strictTiers` at `"refuse"`, setup aborts when a role model of a profile in `profileOrder` is absent and a profile provider is already in the live list.

If `models.profiles` is omitted, the built-in `economy`, `balanced`, and `careful` profiles are used. If you set `models.profiles`, `models.profile` and every name in `profileOrder` must be complete profiles. `models.profile`, `models.profileOrder`, and `models.profiles` are grouped only. A top-level `profile`, `profileOrder`, or `profiles` key is ignored.

Each child session contributes its latest cumulative cost and token counts to the task. Repeated idle notifications replace reported totals, even after a review finishes. Missing counters retain their previous values.

When `budget.taskUsd` is greater than 0, profile-mode `[impl]`, `[impl/*]`, and `[escalate]` refuse after the limit unless the description contains `budget-ok`. The budget is the task spend. It does not change when `/profile` switches the session. When `models.maxStrongPerSession` is greater than 0, profile mode counts `[impl]` and `[escalate]` only while the task is on the last profile in `profileOrder`. That check uses the profile the route selected, which starts from the session profile.

`[escalate]` without `sessionID` is refused. `[review]` with a `sessionID` is refused. Review always starts a fresh session.

The built-in profiles name `github-copilot/tier-cheap`, `tier-wide`, `tier-mid`, and `tier-strong`. Operators must point those aliases at models they actually have.

## Pins and pass-through

`agents.map` (flat alias `delegate`) can remap a label to another agent and optionally pin `model`. Keys may include brackets. A string value is the agent id. An object may set `work` and `model`. A pinned `model` fails closed when that model is missing, and it beats the profile role model. A mapped label with no pin uses the profile role model when the label has a role. A custom label with no role keeps the agent model. A mapped custom label such as `[azdo]` is a valid class label. `azdo` is an agent defined in OpenCode, outside this plugin. The map routes to that existing id. Configured map entries appear in the chief label table.

`[agent/<name>]` is accepted only when the name is in `agents.allow` (flat alias `allowAgents`) or discovery (`agents.discover`, flat alias `discoverAgents`, default on) added it. Pass-through uses the agent's own model. An unknown label error names `allowAgents`, `discoverAgents`, and `delegate`.

## Certification

On child idle the plugin compares the requested model with the actual model. `models.liveCapture` defaults to true, so the resolve and request hooks are preferred when they fire. A mismatch with `models.strictActual` at `"refuse"` (the default) marks `needs-decision` and blocks further routed work on that task. `"flag"` marks only. `"off"` records only. Comparison stays `unknown` when the live list is empty, so picker aliases cannot false-positive.
