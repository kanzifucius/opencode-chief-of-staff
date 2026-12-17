import assert from "node:assert/strict";
import test from "node:test";
import "./harness.mjs";
const { PLUGIN_TOOLS, pluginToolAllowed, pluginToolRefusal, stripPluginTools } =
  await import("../src/policy/tool-access.ts");
const { registeredToolNames } = await import("../src/plugin/tools.ts");

const cfg = {
  delegate: {
    "[pr]": "pr-creator",
    "[azdo]": "azdo",
    "[review]": "my-reviewer",
  },
};

test("PLUGIN_TOOLS names every tool the plugin can register", () => {
  const all = registeredToolNames({
    sessions: true,
    spec: true,
    worktrees: true,
    areas: true,
  });
  assert.deepEqual([...all].sort(), [...PLUGIN_TOOLS].sort());
});

test("the chief may call every plugin tool", () => {
  for (const tool of PLUGIN_TOOLS)
    assert.equal(pluginToolAllowed(tool, "chief", cfg), true, tool);
});

test("other agents are refused every plugin tool and told to switch to the chief", () => {
  for (const agent of ["build", "plan", "general", "explore", undefined]) {
    for (const tool of PLUGIN_TOOLS) {
      assert.equal(
        pluginToolAllowed(tool, agent, cfg),
        false,
        `${agent} ${tool}`,
      );
      assert.match(
        pluginToolRefusal(tool, agent, cfg),
        /Switch to the chief agent/,
      );
    }
  }
});

test("tools that are not the plugin's are never refused", () => {
  for (const agent of ["build", "plan", "chief", "worker", undefined]) {
    assert.equal(pluginToolAllowed("shell", agent, cfg), true);
    assert.equal(pluginToolRefusal("read", agent, cfg), undefined);
  }
});

test("delegates keep only the tools they need", () => {
  assert.equal(pluginToolAllowed("task_submit", "worker", cfg), true);
  assert.equal(pluginToolAllowed("task_close", "worker", cfg), false);
  assert.equal(pluginToolAllowed("task_pr", "pr-creator", cfg), true);
  assert.equal(pluginToolAllowed("task_pr", "worker", cfg), false);
  assert.match(pluginToolRefusal("task_close", "worker", cfg), /chief tool/);
});

test("an agent mapped through delegate takes the role of its label", () => {
  assert.equal(pluginToolAllowed("task_submit", "azdo", cfg), false);
  assert.equal(pluginToolAllowed("task_submit", "my-reviewer", cfg), true);
  assert.equal(pluginToolAllowed("task_verify", "my-reviewer", cfg), true);
  assert.equal(pluginToolAllowed("task_close", "my-reviewer", cfg), false);
});

test("stripPluginTools removes only the plugin tools the agent may not call", () => {
  const build = {
    read: {},
    shell: {},
    task_open: {},
    task_pr: {},
    task_status: {},
  };
  stripPluginTools(build, "build", cfg);
  assert.deepEqual(Object.keys(build), ["read", "shell"]);

  const chief = { read: {}, task_open: {}, task_pr: {} };
  stripPluginTools(chief, "chief", cfg);
  assert.deepEqual(Object.keys(chief), ["read", "task_open", "task_pr"]);

  const worker = { read: {}, task_open: {}, task_submit: {}, task_status: {} };
  stripPluginTools(worker, "worker", cfg);
  assert.deepEqual(Object.keys(worker), ["read", "task_submit", "task_status"]);
});
