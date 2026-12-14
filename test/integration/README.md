# Packaged OpenCode smoke test

After `npm ci`, run `node test/integration/opencode.mjs` from the repository root with Git, tar and OpenCode on PATH. Verified on macOS with OpenCode 2.5.1, Node 22.22.3 and `@opencode/plugin` 2.4.5. The server banner and HTTP responses are version-sensitive.

This opt-in check runs the extracted `npm pack` contents with the checkout's installed dependencies. A private loopback server uses a temporary home and an allow-list of environment variables. A companion plugin reads the real tool registry. Both the home repository and its nested detached Git worktree must expose the packaged plugin, agents and tools. The test creates and moves a session and checks its location and zero cost. Missing profile provider warnings are expected; no prompts or generation requests are sent.

The server reports TUI entry-point discovery only. Interactive rendering and keybindings require a terminal client and are unverified. The test does not execute tools or exercise model-driven delegation. Ordinary `npm test` uses the stub SDK and does not launch this runtime.
