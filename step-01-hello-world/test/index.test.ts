import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

const toolList = z.object({ tools: z.array(z.object({ name: z.string() })) });

const toolResult = z.object({
	isError: z.boolean().optional(),
	content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
	structuredContent: z.record(z.string(), z.string()).optional(),
});

// Sends one MCP message to the Worker and checks the result against a schema.
async function send<T>(result: z.ZodType<T>, method: string, params: object = {}): Promise<T> {
	const response = await exports.default.fetch("https://example.com/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	expect(response.status).toBe(200);
	// The answer arrives as an event stream: the JSON is on the "data:" line.
	const body = await response.text();
	const data = body.split("\n").find((line) => line.startsWith("data: "));
	const message: unknown = JSON.parse(data?.slice(6) ?? body);
	return z.object({ result }).parse(message).result;
}

async function callTool(name: string, args: Record<string, string>) {
	return send(toolResult, "tools/call", { name, arguments: args });
}

it("serves nothing outside /mcp", async () => {
	const response = await exports.default.fetch("https://example.com/");
	expect(response.status).toBe(404);
});

it("lists both tools", async () => {
	const { tools } = await send(toolList, "tools/list");
	expect(tools.map((tool) => tool.name)).toEqual(["greet", "get_time"]);
});

it("greets a person by name", async () => {
	const result = await callTool("greet", { name: "Ayesha" });
	expect(result.structuredContent?.greeting).toContain("Ayesha");
});

it("refuses to greet an empty name", async () => {
	const result = await callTool("greet", { name: "  " });
	expect(result.isError).toBe(true);
});

it("gives the time in a valid time zone", async () => {
	const result = await callTool("get_time", { timezone: "Asia/Karachi" });
	const { localTime, utc } = result.structuredContent ?? {};
	// Karachi is always 5 hours ahead of UTC.
	const hour = (new Date(utc ?? "").getUTCHours() + 5) % 24;
	expect(localTime).toContain(` ${String(hour).padStart(2, "0")}:`);
});

it("uses UTC when no time zone is given", async () => {
	const result = await callTool("get_time", {});
	expect(result.structuredContent?.timezone).toBe("UTC");
});

it("explains how to fix a time zone that does not exist", async () => {
	const result = await callTool("get_time", { timezone: "Lahore" });
	expect(result.isError).toBe(true);
	expect(result.content[0]?.text).toContain("Asia/Karachi");
});

it("keeps 20 calls at once apart", async () => {
	const names = Array.from({ length: 20 }, (_, i) => `Customer-${i + 1}`);
	// Promise.all starts every call before waiting for any answer.
	const results = await Promise.all(names.map((name) => callTool("greet", { name })));
	const greetings = results.map((result) => result.structuredContent?.greeting);
	expect(greetings).toEqual(names.map((name) => `Hello, ${name}! Welcome to Stockroom.`));
});
