# opencode-chief-of-staff

An [OpenCode](https://opencode.ai) V2 plugin for the chief of staff pattern: one coordinating agent in a home repo that delegates work in sub-repos to sub-agents.

The pattern usually lives in prompts, and prompts get skipped. This plugin moves the rules that matter into code. A delegation that skips a step is rejected with a message saying what to do next.

**Docs:** [kanzifucius.github.io/opencode-chief-of-staff](https://kanzifucius.github.io/opencode-chief-of-staff/). Preview locally with `cd docs-site && python3 -m pip install -r requirements.txt && python3 -m mkdocs serve`.

Status: version 0.1.3. Read the docs before relying on it. It has not been run on GitHub Copilot models.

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

Define the four picker aliases and point each at a model you have. Profile routing is the default and uses the built-in `economy`, `balanced` and `careful` profiles. Start the chief session on `github-copilot/tier-strong`. Set `models.routing` to `"tiers"` only if you want the older label table.

```jsonc
{
  "default_agent": "chief",
  "providers": {
    "github-copilot": {
      "models": {
        "tier-cheap":  { "modelID": "<small, fast model>",     "name": "Tier: cheap" },
        "tier-wide":   { "modelID": "<large-context model>",   "name": "Tier: wide" },
        "tier-mid":    { "modelID": "<everyday coding model>", "name": "Tier: mid" },
        "tier-strong": { "modelID": "<strongest model>",       "name": "Tier: strong" }
      }
    }
  },
  "plugins": [{
    "package": "opencode-chief-of-staff",
    "options": {}
  }]
}
```

Start OpenCode in the home repo, pick the `chief` agent, and run `/chief-init`.

Full setup, task flow, options, tools, and commands are on the [docs site](https://kanzifucius.github.io/opencode-chief-of-staff/).

## Licence

MIT. See [LICENSE](LICENSE).
