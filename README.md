# opencode-chief-of-staff

An [OpenCode](https://opencode.ai) V2 plugin for the chief of staff pattern: one coordinating agent in a home repo that delegates work in sub-repos to sub-agents.

The pattern usually lives in prompts, and prompts get skipped. This plugin moves the rules that matter into code. A delegation that skips a step is rejected with a message saying what to do next.

**Docs:** [kanzifucius.github.io/opencode-chief-of-staff](https://kanzifucius.github.io/opencode-chief-of-staff/). Preview locally with `cd docs-site && python3 -m pip install -r requirements.txt && python3 -m mkdocs serve`.

Status: version 0.5.7-rc.1. Read the docs before relying on it. It has not been run on GitHub Copilot models.

## Requirements

- OpenCode V2. Developed and run on 2.4.5. It does not work on V1.
- `git` on the path.
- Tests: Node 22.18 or later.

## Install

The package is not on npm. Install it from git or from a local copy.

```bash
opencode plugin add github:kanzifucius/opencode-chief-of-staff
```

Or clone the repository and list the directory in the home repo `opencode.jsonc`:

```jsonc
{
  "plugins": ["/path/to/opencode-chief-of-staff"]
}
```

## Minimal config

Profile routing is the default. The config below sets the two profiles explicitly. Start the chief session on `github-copilot/claude-opus-5.5`. Without a `models` block the code falls back to built-in profiles that name `github-copilot/tier-*` aliases you would have to define yourself.

```jsonc
{
  "default_agent": "chief",
  "plugins": [{
    "package": "opencode-chief-of-staff",
    "options": {
      "models": {
        "profile": "balanced",
        "profileOrder": ["economy", "balanced"],
        "profiles": {
          "balanced": {
            "chief": "github-copilot/claude-opus-5.5",
            "scout": "github-copilot/claude-haiku-5.5",
            "worker": "github-copilot/claude-sonnet-5.5",
            "reviewer": "github-copilot/claude-opus-5.5",
            "prCreator": "github-copilot/claude-haiku-5.5"
          },
          "economy": {
            "chief": "github-copilot/claude-opus-5.5",
            "scout": "github-copilot/claude-haiku-5.5",
            "worker": "github-copilot/claude-sonnet-5.5",
            "reviewer": "github-copilot/claude-sonnet-5.5",
            "prCreator": "github-copilot/claude-haiku-5.5"
          }
        }
      }
    }
  }]
}
```

Start OpenCode in the home repo, pick the `chief` agent, and run `/chief-init`.

## Your own agents

Options are grouped. Flat top-level keys are not read.

| Grouped | Default | Schema |
| --- | --- | --- |
| `agents.map` | `{}` | Object. Keys are class labels matching `[a-z][a-z0-9/-]*`, with or without brackets (`[azdo]` or `azdo`). A string value is the agent id (`[a-z][\w-]*`). An object value is `{ "agent": string, "work"?: boolean, "model"?: string }`. Custom labels default `work` to false. `impl` and `review` keys default `work` to true unless `work` is false. A pin beats the profile role model. |
| `agents.allow` | `[]` | Array of agent id strings. Those ids may run under `[agent/<name>]`. |
| `agents.discover` | `true` | Boolean. When true, eligible user agents (`mode` `subagent` or `all`, not hidden, not built-in) join the pass-through allowlist and the chief label table. |

`azdo` in the examples is an agent defined in OpenCode, outside this plugin. The map only routes to that existing id. A mapped label such as `[azdo]` is accepted once that key is in `agents.map`. Without a map entry, an unknown label is refused. The error names `agents.allow`, `agents.discover`, and `agents.map`.

```jsonc
"agents": {
  "map": {
    "[azdo]": "azdo",
    "pr": { "agent": "pr-creator", "work": true, "model": "github-copilot/claude-sonnet-5.5" }
  },
  "allow": ["docs"],
  "discover": true
}
```

Full setup, task flow, options, tools, and commands are on the [docs site](https://kanzifucius.github.io/opencode-chief-of-staff/).

## Licence

MIT. See [LICENSE](LICENSE).
