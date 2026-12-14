import { Plugin } from "@opencode/plugin"
import { PACKAGE } from "./config/resolve.ts"
import { createServices } from "./plugin/services.ts"
import { registerCommands } from "./plugin/commands.ts"
import { registerAgents } from "./plugin/agents.ts"
import { registerGuards, registerHooks } from "./plugin/hooks.ts"
import { registerTools } from "./plugin/tools.ts"

export default Plugin.define({
  id: PACKAGE.name,
  async setup(ctx) {
    const services = await createServices(ctx)
    await registerCommands(services)
    await registerAgents(services)
    await registerGuards(services)
    await registerTools(services)
    await registerHooks(services)
  },
})

export { registeredToolNames, requiredToolWarnings } from "./plugin/tools.ts"
export { formatInit, initAt, initHome } from "./init/command.ts"
export {
  briefHeadings,
  handoffNote,
  isReadOnlyLabel,
  stripWriteTools,
  trimLines,
  trimMessages,
  applyContextHandoff,
  WRITE_TOOLS,
} from "./policy/context.ts"
export {
  loadAreas,
  parseAreaFile,
  splitFrontMatter,
  areaMigrationInstruction,
  formatAreaIssues,
  ensureClone,
} from "./tools/areas.ts"
