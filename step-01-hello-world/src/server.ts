import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Called once per request, so no request can see another request's data.
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet a person",
			description:
				"Return a friendly greeting for one person. Use it when the user asks to greet, welcome or say hello to someone by name.",
			inputSchema: z.object({
				name: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe("The name of the person to greet, such as Ayesha"),
			}),
			outputSchema: z.object({ greeting: z.string() }),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom.`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Return the current date and time in one time zone. Use it when the user asks what time or what day it is, here or in another place.",
			inputSchema: z.object({
				timezone: z
					.string()
					.max(64)
					.optional()
					.describe(
						"An IANA time zone name, such as Asia/Karachi. A city name alone is not valid. Leave it out for UTC.",
					),
			}),
			outputSchema: z.object({
				timezone: z.string(),
				localTime: z.string(),
				utc: z.string(),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ timezone = "UTC" }) => {
			const now = new Date();
			let localTime: string;
			try {
				localTime = new Intl.DateTimeFormat("en-GB", {
					dateStyle: "full",
					timeStyle: "long",
					timeZone: timezone,
				}).format(now);
			} catch {
				// Intl throws for an unknown zone. Say how to fix it, so the model
				// can correct the input and call the tool again.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${timezone}" is not a valid IANA time zone name. Call get_time again with a valid one, such as Asia/Karachi.`,
						},
					],
				};
			}
			return {
				content: [{ type: "text", text: `${localTime} (${timezone})` }],
				structuredContent: { timezone, localTime, utc: now.toISOString() },
			};
		},
	);

	return server;
}
