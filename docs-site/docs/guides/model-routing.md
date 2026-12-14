---
title: "Model routing"
description: "Profile routing as the default, and the older tier router as an opt-in."
keywords: ["routing", "profile", "tiers", "models", "verify"]
---

The chief starts a `subagent` description with a class label. Before the call runs, the router decides whether the call may proceed, which agent runs, and which model OpenCode should use. A `model` the caller passed is deleted. A follow-up that omits the label keeps the child's current model.

The plugin does not set the chief session model. Built-in agent specs set description, mode, prompt, and permissions. They do not set `model`.

## Profile routing

Profile routing is the default. Set `models.routing` to `"tiers"` if you want the older label-to-tier router.

The person names the starting profile in `models.profile` (default name `"balanced"`). `/profile` with no argument shows the active profile for this session. The reply lists the chief, scout, worker, reviewer, and prCreator models, and `models.profileOrder`. `/profile <name>` switches the active profile for this session only. Another chief session stays on `models.profile` until that session runs `/profile`. The choice is stored under the state folder as `profiles/<session-id>.json`. A missing or stale file falls back to `models.profile`. A task that has not yet recorded a route profile starts on the session profile. A task that already has a route profile keeps that cursor, including any step after a failed verify. A task label does not pick the profile.

Each profile names four required models: `chief`, `scout`, `worker`, and `reviewer`. `prCreator` is optional. An omitted `prCreator` uses that profile's worker model. Refs are `provider/id` or `provider/id#variant`. A missing model or variant refuses the route. Profile routing does not drop `#variant` and send the base model.

| Label | Role model |
| --- | --- |
| `[lookup]`, `[size]`, `[map]`, `[gather]`, `[gather/deep]` | profile scout |
| `[impl]`, `[impl/low]`, `[impl/normal]`, `[impl/high]`, `[escalate]` | profile worker |
| `[review]`, `[review/standards]`, `[review/spec]` | profile reviewer |

Size still decides whether a heavy task gathers. A light task still refuses gather. Complexity and stakes do not choose the model. `task_complexity` and `task_stakes` tell the chief to send `[impl]`. They do not tell the chief to implement the task. `features.chiefSelfImpl` has no effect while profile routing is on. The chief description says the chief never edits product code, and product edits stay denied.

If the reviewer model is the same listed model as the worker, narration says independence is unverified. The route still runs.

The plugin checks the chief session model against the chief model of the profile this route uses. That profile is the session profile from `/profile`, or `models.profile` when the session has no override, unless the task already recorded a later route profile. A known mismatch on `[lookup]`, `[size]`, or `[map]` warns and the route continues. A known mismatch on any other label refuses the route. The message tells you to switch the session model or run `/profile`. The plugin does not switch the profile to match the session model. The person chose the profile. Changing it would also change the scout, worker, and reviewer models. A missing session model warns once and the route continues.

### Failed verify

`task_verify` records `fail`. The next new `[impl]` or `[escalate]` for that task uses the next name in `models.profileOrder` after the profile the task is on. A task with no recorded route profile starts from the session profile. A later implement stays on that profile until the next verify. A follow-up with no label keeps the child model. Send `[escalate]` with the existing `sessionID` to move that session. After the last profile has already failed, the next implement or escalate is refused and the chief is told to ask the user.

### Close in profile mode

Every task needs a finished review and a passing `task_verify` before `task_close` or `task_pr`. On `task_pr`, force can skip a missing or failed verify, an unfinished review, pending findings, and a status that is not ready. Force cannot skip a dirty tree, a default-branch push, or a force-push. Ask the user before you pass force.

### Example profile config

```jsonc
"models": {
  "routing": "profile",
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

If `models.profiles` is omitted, the built-in `economy`, `balanced`, and `careful` profiles are used. If you set `models.profiles`, `models.profile` and every name in `profileOrder` must be complete profiles. Any `models.routing` value other than `"tiers"` or `"profile"` warns and stays `"profile"`. Those names are grouped only. A top-level `routing` or `profiles` key is ignored.

When `budget.taskUsd` is greater than 0, profile-mode `[impl]`, `[impl/*]`, and `[escalate]` refuse after the limit unless the description contains `budget-ok`. The budget is the task spend. It does not change when `/profile` switches the session. When `models.maxStrongPerSession` is greater than 0, profile mode counts `[impl]` and `[escalate]` only while the task is on the last profile in `profileOrder`. That check uses the profile the route selected, which starts from the session profile.

## Tier routing

Set `models.routing` to `"tiers"` for the older label-to-tier router.

| Label | Tier | Agent |
| --- | --- | --- |
| `[lookup]`, `[size]`, `[map]` | cheap | scout |
| `[gather]` | wide | scout |
| `[gather/deep]` | mid | scout |
| `[impl/low]` | cheap | worker |
| `[impl/normal]` | mid | worker |
| `[impl/high]` | strong | worker |
| `[review]` | strong, or `models.tiers.review` when that list has a live model | reviewer |
| `[review/standards]`, `[review/spec]` | same as `[review]`. Default. Set `features.reviewAxes` to `false` to send `[review]` instead | reviewer |
| `[escalate]` | strong, unless `agents.map.escalate` sets another tier | follow-up, needs `sessionID` |

`[escalate]` without `sessionID` is refused. `[review]` with a `sessionID` is refused. Review always starts a fresh session.

The router walks `models.tiers` in order. The first live `provider/id` wins. A `#variant` is sent only when the listed model exposes that variant. A missing variant is skipped. It is not sent as the base model. If every entry is missing, the route fails closed.

High stakes raise a cheap implement tier to mid. Complexity corrects a wrong `[impl/*]` label. When complexity and `chiefSelfImpl` are on, low complexity and low stakes refuse `[impl/*]` so the chief implements.

Default tier lists name `github-copilot/tier-cheap`, `tier-wide`, `tier-mid`, and `tier-strong`, with fallbacks. Operators must point the aliases at models they actually have.

```jsonc
"models": {
  "routing": "tiers",
  "tiers": {
    "cheap": ["github-copilot/tier-cheap"],
    "wide": ["github-copilot/tier-wide"],
    "mid": ["github-copilot/tier-mid#medium"],
    "strong": ["github-copilot/tier-strong"]
  }
}
```

## Pins and pass-through

`agents.map` (flat alias `delegate`) can remap a label to another agent and optionally pin `model` or `tier`. Keys may include brackets. A string value is the agent id. An object may set `work`, `tier`, and `model`. Model precedence: pinned `model` (fail-closed), then `tier`, then the OpenCode agent model. In profile mode a pin still beats the profile model. A mapped custom label such as `[azdo]` is a valid class label. `azdo` is an agent defined in OpenCode, outside this plugin. The map routes to that existing id. Configured map entries appear in the chief label table.

`[agent/<name>]` is accepted only when the name is in `agents.allow` (flat alias `allowAgents`) or discovery (`agents.discover`, flat alias `discoverAgents`, default on) added it. Pass-through uses the agent's own model. An unknown label error names `allowAgents`, `discoverAgents`, and `delegate`.

## Certification

On child idle the plugin compares the requested model with the actual model. `models.liveCapture` defaults to true, so the resolve and request hooks are preferred when they fire. A mismatch with `models.strictActual` at `"refuse"` (the default) marks `needs-decision` and blocks further routed work on that task. `"flag"` marks only. `"off"` records only. Comparison stays `unknown` when the live list is empty, so picker aliases cannot false-positive.
