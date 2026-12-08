/**
 * AgentGratuity — Better service deserves better tokens.
 *
 * Pi extension entry point. Load with `pi -e ./extensions/agentgratuity.ts`
 * or install as a package: `pi install npm:agentgratuity`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAgentGratuity } from "../src/adapters/pi/adapter.ts";

export default function agentGratuity(pi: ExtensionAPI): void {
  createAgentGratuity(pi);
}
