import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { badInput } from "../src/bad-example.ts";

const toolList = z.object({
	tools: z.array(
		z.object({
			name: z.string(),
			annotations: z.object({ readOnlyHint: z.boolean(), destructiveHint: z.boolean() }),
		}),
	),
});

const toolResult = z.object({
	isError: z.boolean().optional(),
	content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
	structuredContent: z.record(z.string(), z.unknown()).optional(),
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

async function callTool(name: string, args: Record<string, string | number>) {
	return send(toolResult, "tools/call", { name, arguments: args });
}

// Saves a note and returns its ID.
async function saveNote(args: Record<string, string>): Promise<string> {
	const result = await callTool("create_note", args);
	return z.object({ id: z.string() }).parse(result.structuredContent).id;
}

const MISSING_ID = "1234567890123-abcdef12";

it("serves nothing outside /mcp", async () => {
	const response = await exports.default.fetch("https://example.com/");
	expect(response.status).toBe(404);
});

it("lists the four notes tools", async () => {
	const { tools } = await send(toolList, "tools/list");
	expect(tools.map((tool) => tool.name)).toEqual([
		"list_notes",
		"get_note",
		"create_note",
		"delete_note",
	]);
});

it("tells apps which tools only read and which one destroys", async () => {
	const { tools } = await send(toolList, "tools/list");
	const hints = tools.map(({ name, annotations }) => [
		name,
		annotations.readOnlyHint,
		annotations.destructiveHint,
	]);
	expect(hints).toEqual([
		["list_notes", true, false],
		["get_note", true, false],
		["create_note", false, false],
		["delete_note", false, true],
	]);
});

it("gives a readable text beside the data", async () => {
	const id = await saveNote({ company: "Karachi Foods", contact: "Ali", summary: "Price list" });
	const result = await callTool("get_note", { id });
	expect(result.content[0]?.text).toContain("Contact: Ali\nPrice list");
});

it("saves a note and reads it back", async () => {
	const id = await saveNote({
		company: "Karachi Foods",
		contact: "Ali",
		summary: "Wants a price list",
		followUpDate: "2027-01-01",
	});
	const result = await callTool("get_note", { id });
	expect(result.structuredContent).toMatchObject({
		id,
		company: "Karachi Foods",
		contact: "Ali",
		summary: "Wants a price list",
		followUpDate: "2027-01-01",
	});
});

it("saves a note without a contact or a date", async () => {
	const id = await saveNote({ company: "Lahore Traders", summary: "Nobody picked up" });
	const result = await callTool("get_note", { id });
	expect(result.structuredContent).not.toHaveProperty("contact");
});

it.each([
	["no company", { summary: "Wants a price list" }],
	["an empty summary", { company: "Karachi Foods", summary: "  " }],
	["a summary that is too long", { company: "Karachi Foods", summary: "x".repeat(1001) }],
	["a day in words", { company: "Karachi Foods", summary: "Call", followUpDate: "Monday" }],
	[
		"a day that does not exist",
		{ company: "Karachi Foods", summary: "Call", followUpDate: "2027-02-30" },
	],
])("refuses a note with %s", async (_, args) => {
	const result = await callTool("create_note", args);
	expect(result.isError).toBe(true);
});

it("lists notes newest first, for one company", async () => {
	const older = await saveNote({ company: "Quetta Fruits", summary: "First call" });
	// IDs use milliseconds, so wait for the clock to move on.
	await new Promise((resolve) => {
		setTimeout(resolve, 5);
	});
	const newer = await saveNote({ company: "Quetta Fruits", summary: "Second call" });
	await saveNote({ company: "Multan Mills", summary: "Another company" });

	const result = await callTool("list_notes", { company: "quetta" });
	expect(result.structuredContent).toMatchObject({
		notes: [{ id: newer }, { id: older }],
		hasMore: false,
	});
});

it("says when there are more notes than the limit", async () => {
	await saveNote({ company: "Sialkot Sports", summary: "One" });
	await saveNote({ company: "Sialkot Sports", summary: "Two" });
	const result = await callTool("list_notes", { company: "Sialkot", limit: 1 });
	expect(result.structuredContent).toMatchObject({ hasMore: true });
});

it("keeps the longest allowed note, in Urdu script", async () => {
	const longName = "\u06A9".repeat(100);
	const args = { company: longName, contact: longName, summary: "\u06A9".repeat(1000) };
	const id = await saveNote(args);
	const result = await callTool("get_note", { id });
	expect(result.structuredContent).toMatchObject(args);
});

it("deletes a note", async () => {
	const id = await saveNote({ company: "Karachi Foods", summary: "Saved by mistake" });
	expect((await callTool("delete_note", { id })).isError).toBeUndefined();
	expect((await callTool("get_note", { id })).isError).toBe(true);
});

it.each(["get_note", "delete_note"])("%s says how to recover from a missing note", async (tool) => {
	const result = await callTool(tool, { id: MISSING_ID });
	expect(result.isError).toBe(true);
	expect(result.content[0]?.text).toContain("use list_notes");
});

it.each([
	[
		"create_note",
		{ company: "Karachi Foods", summary: "Call", followUpDate: "Monday" },
		"YYYY-MM-DD",
	],
	["create_note", { summary: "Call" }, "ask the user"],
	["get_note", { id: "12" }, "Use list_notes"],
])("%s explains how to fix a wrong input", async (tool, args, advice) => {
	const result = await callTool(tool, args);
	expect(result.isError).toBe(true);
	expect(result.content[0]?.text).toContain(advice);
});

it("shows the bad example accepting an empty call that create_note refuses", async () => {
	expect(badInput.safeParse({}).success).toBe(true);
	expect((await callTool("create_note", {})).isError).toBe(true);
});

it("tells apps to offer a note when the user reports a call", async () => {
	const result = await send(z.object({ instructions: z.string() }), "initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "test", version: "1.0.0" },
	});
	expect(result.instructions).toContain("offer to save");
});

it("shows the contact in the list, so a model can tell whose note it is", async () => {
	await saveNote({ company: "Hyderabad Bakers", contact: "Bilal", summary: "Wants soap" });
	const result = await callTool("list_notes", { company: "Hyderabad" });
	expect(result.structuredContent).toMatchObject({ notes: [{ contact: "Bilal" }] });
	expect(result.content[0]?.text).toContain("Hyderabad Bakers (Bilal)");
});
