import { exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createServer } from "../src/server.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";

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

// One signed-in person makes all the calls in this file.
const { access: token } = await connectNewPerson("rep@example.com");

// Sends one MCP message and checks the result against a schema.
async function send<T>(result: z.ZodType<T>, method: string, params: object = {}): Promise<T> {
	const response = await exports.default.fetch(mcpRequest(token, method, params));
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

it("lists the four notes tools and the admin tool", async () => {
	const { tools } = await send(toolList, "tools/list");
	expect(tools.map((tool) => tool.name)).toEqual([
		"list_notes",
		"get_note",
		"create_note",
		"delete_note",
		"list_company_members",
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
		["list_company_members", true, false],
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

const resourceList = z.object({
	resources: z.array(
		z.object({ uri: z.string(), title: z.string(), description: z.string(), mimeType: z.string() }),
	),
});

const resourceText = z.object({
	contents: z.array(z.object({ uri: z.string(), mimeType: z.string(), text: z.string() })),
});

it("offers one address pattern for every note", async () => {
	const result = await send(
		z.object({ resourceTemplates: z.array(z.object({ uriTemplate: z.string() })) }),
		"resources/templates/list",
	);
	expect(result.resourceTemplates).toMatchObject([{ uriTemplate: "note://{id}" }]);
});

it("lists a note under a name that a rep can recognise, and reads it by its address", async () => {
	const id = await saveNote({
		company: "Faisalabad Textiles",
		contact: "Sana",
		summary: "Wants samples",
	});
	const { resources } = await send(resourceList, "resources/list");
	const listed = resources.find((resource) => resource.uri === `note://${id}`);
	const today = new Date().toISOString().slice(0, 10);
	expect(listed).toMatchObject({
		title: `Faisalabad Textiles, Sana, ${today}`,
		description: "Wants samples",
	});

	const { contents } = await send(resourceText, "resources/read", { uri: `note://${id}` });
	expect(contents[0]?.text).toContain("Contact: Sana\nWants samples");
});

it("leaves the contact out of the title when there is none", async () => {
	const id = await saveNote({ company: "Gujrat Fans", summary: "Nobody picked up" });
	const { resources } = await send(resourceList, "resources/list");
	const listed = resources.find((resource) => resource.uri === `note://${id}`);
	expect(listed?.title).toMatch(/^Gujrat Fans, \d{4}-\d{2}-\d{2}$/);
});

it("lists only the 50 newest notes, and still opens an older one", async () => {
	const oldest = await saveNote({ company: "Peshawar Tea", summary: "The oldest note" });
	// IDs use milliseconds, so wait for the clock to move on.
	await new Promise((resolve) => {
		setTimeout(resolve, 5);
	});
	await Promise.all(
		Array.from({ length: 50 }, () => saveNote({ company: "Peshawar Tea", summary: "Newer" })),
	);

	const { resources } = await send(resourceList, "resources/list");
	expect(resources).toHaveLength(50);
	expect(resources.map((resource) => resource.uri)).not.toContain(`note://${oldest}`);

	const { contents } = await send(resourceText, "resources/read", { uri: `note://${oldest}` });
	expect(contents[0]?.text).toContain("The oldest note");
});

it.each([
	["a missing note", MISSING_ID],
	["an ID that is not a note ID", "42"],
])("answers a read of %s with a clear error", async (_, id) => {
	const response = await exports.default.fetch(
		mcpRequest(token, "resources/read", { uri: `note://${id}` }),
	);
	expect(await response.text()).toContain("Note not found");
});

// The test runtime can't read a stream that another request writes to, so this
// checks when the server reports a change. To see the message itself arrive,
// hold a subscriptions/listen stream open against npm run dev (see NOTES.md).
it("reports a change when a note is saved or deleted, and only then", async () => {
	let changes = 0;
	const handler = createMcpHandler(() =>
		createServer({ userId: "rep", orgId: "shop", role: "member" }, () => {
			changes += 1;
		}),
	);
	const call = async (name: string, args: object) => {
		const response = await handler.fetch(
			mcpRequest(token, "tools/call", { name, arguments: args }),
		);
		return response.text();
	};

	const saved = await call("create_note", { company: "Multan Mills", summary: "New order" });
	expect(changes).toBe(1);
	const id = /\d{13}-[0-9a-f]{8}/.exec(saved)?.[0];
	await call("list_notes", {});
	await call("delete_note", { id: MISSING_ID });
	expect(changes).toBe(1);
	await call("delete_note", { id });
	expect(changes).toBe(2);
});

async function summaryPrompt(args: Record<string, string>): Promise<string> {
	const { messages } = await send(
		z.object({
			messages: z.array(z.object({ role: z.string(), content: z.object({ text: z.string() }) })),
		}),
		"prompts/get",
		{ name: "summarize_notes", arguments: args },
	);
	expect(messages).toMatchObject([{ role: "user" }]);
	return messages[0]?.content.text ?? "";
}

it("offers one prompt, with an optional company", async () => {
	const { prompts } = await send(
		z.object({
			prompts: z.array(
				z.object({
					name: z.string(),
					arguments: z.array(z.object({ name: z.string(), required: z.boolean().optional() })),
				}),
			),
		}),
		"prompts/list",
	);
	expect(prompts).toHaveLength(1);
	expect(prompts[0]?.name).toBe("summarize_notes");
	expect(prompts[0]?.arguments.map((argument) => argument.name)).toEqual(["company"]);
	expect(prompts[0]?.arguments[0]?.required).not.toBe(true);
});

it.each([
	["no company", {}],
	["an empty company", { company: " " }],
])("asks for the last 7 days when the prompt gets %s", async (_, args) => {
	const text = await summaryPrompt(args);
	const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
	expect(text).toContain(`saved on or after ${weekAgo}`);
	expect(text).toContain("list_notes");
	expect(text).toContain("summary is incomplete");
});

it("asks for one company's notes, whatever their date", async () => {
	const text = await summaryPrompt({ company: "Karachi Foods" });
	expect(text).toContain('list_notes with company "Karachi Foods"');
	expect(text).toContain("summary is incomplete");
	expect(text).not.toContain("7 days");
});
