import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// A deliberately BAD version of create_note, for BAD-VS-GOOD.md.
// The real server never imports this file, so no app ever sees this tool.
export const badInput = z.object({
	data: z.string().optional(),
	name: z.string().optional(),
	info: z.string().optional(),
	when: z.string().optional(),
});

export function registerBadTool(server: McpServer): void {
	server.registerTool(
		"save_data",
		{ description: "Saves data.", inputSchema: badInput },
		// It stores nothing and still says "ok", so the model can't tell that a call was useless.
		() => ({ content: [{ type: "text", text: "ok" }] }),
	);
}
