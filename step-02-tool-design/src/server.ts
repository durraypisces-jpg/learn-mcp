import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	createNote,
	deleteNote,
	getNote,
	listedNoteSchema,
	listNotes,
	noteSchema,
} from "./notes.ts";
import type { Note } from "./notes.ts";

const company = z
	.string("Give the name of the customer's company as text. If you don't know it, ask the user.")
	.trim()
	.min(1)
	.max(100);

const noteId = z
	.string()
	.regex(
		/^\d{13}-[0-9a-f]{8}$/,
		"This is not a note ID. Use list_notes to find the note and copy its ID exactly.",
	)
	.describe("The note's ID, exactly as list_notes or create_note returned it");

// The text is for people and for apps that show only text. The structured
// content is the same answer as data, for the model and for later widgets.
function answer<T extends object>(text: string, structuredContent: T) {
	return { content: [{ type: "text" as const, text }], structuredContent };
}

function failure(text: string) {
	return { content: [{ type: "text" as const, text }], isError: true };
}

// Says what went wrong and what to do next, so the model can recover by itself.
const NOT_FOUND =
	"Note not found. The note may have been deleted or the ID may be incorrect. Please check the note ID or use list_notes to find the correct note.";

function describeNote(note: Note): string {
	const lines = [`${note.company}, saved ${note.createdAt.slice(0, 10)}`];
	if (note.contact) {
		lines.push(`Contact: ${note.contact}`);
	}
	if (note.followUpDate) {
		lines.push(`Follow up: ${note.followUpDate}`);
	}
	lines.push(note.summary);
	return lines.join("\n");
}

// Hints about side effects. Apps use them to decide when to ask the user first.
// They are not a protection: the server must still check every call itself.
// openWorldHint is false because the tools touch only our own storage.
const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
// Without destructiveHint: false, apps assume that a tool which writes may destroy.
const ADDS = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: false,
};
const DELETES = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: true,
	openWorldHint: false,
};

// Some apps show the model only tool names until it looks for a tool. These
// instructions can reach it earlier, so they name the moment when a note helps.
const INSTRUCTIONS =
	"This server keeps a sales team's notes about customer calls and visits. When the user reports a call, visit or meeting with a customer but hasn't asked to save it, offer to save it as a customer note, and save it once they agree.";

// Called once per request, so no request can see another request's data.
export function createServer(): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-02", version: "1.2.0" },
		{ instructions: INSTRUCTIONS },
	);

	server.registerTool(
		"list_notes",
		{
			title: "List customer notes",
			description:
				"List saved notes about customer calls and visits, newest first. Use it when the user asks what was said, agreed or planned with customers, or to find a note's ID. Returns the ID, company, contact, dates and first words of each note. Use get_note for the full text.",
			inputSchema: z.object({
				company: company
					.optional()
					.describe(
						"Only notes about companies whose name contains this text, such as Karachi Foods. Leave it out for all companies.",
					),
				limit: z.int().min(1).max(50).default(10).describe("The most notes to return"),
			}),
			outputSchema: z.object({ notes: z.array(listedNoteSchema), hasMore: z.boolean() }),
			annotations: READS,
		},
		async (input) => {
			const { notes, hasMore } = await listNotes(env.NOTES, input);
			if (notes.length === 0) {
				return answer("No notes found.", { notes, hasMore });
			}
			const lines = notes.map((note) => {
				const followUp = note.followUpDate ? `, follow up ${note.followUpDate}` : "";
				const contact = note.contact ? ` (${note.contact})` : "";
				return `${note.id}: ${note.company}${contact}, ${note.createdAt.slice(0, 10)}${followUp}: ${note.preview}`;
			});
			if (hasMore) {
				lines.push("There are more notes. Filter by company or raise the limit to see them.");
			}
			return answer(lines.join("\n"), { notes, hasMore });
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Read one customer note",
			description:
				"Read the full text of one saved customer note by its ID. Use it when the user wants all the details of a note. If you don't have the ID, find it with list_notes.",
			inputSchema: z.object({ id: noteId }),
			outputSchema: noteSchema,
			annotations: READS,
		},
		async ({ id }) => {
			const note = await getNote(env.NOTES, id);
			return note ? answer(describeNote(note), note) : failure(NOT_FOUND);
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Save a customer call or visit note",
			description:
				"Save a customer call, visit or meeting as a new note. Use it when the user asks to save, note, log or remember what happened with a customer, or agrees to save a call or visit they just reported. It always adds a note and never changes an old one.",
			inputSchema: z.object({
				company: company.describe("The customer's company name, such as Karachi Foods"),
				contact: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.optional()
					.describe(
						"The person the user dealt with, such as Ali. Leave it out when the user names nobody.",
					),
				summary: z
					.string()
					.trim()
					.min(1)
					.max(1000)
					.describe("What was discussed or agreed, using only what the user said"),
				followUpDate: z.iso
					.date(
						"Give a real calendar date as YYYY-MM-DD, such as 2027-01-04, not a word such as Monday.",
					)
					.optional()
					.describe(
						"The day to follow up, as YYYY-MM-DD. Turn words such as Monday into the calendar date. Leave it out when the user mentions no day.",
					),
			}),
			outputSchema: noteSchema,
			annotations: ADDS,
		},
		async (input) => {
			const note = await createNote(env.NOTES, input);
			return answer(`Saved note ${note.id} about ${note.company}.`, note);
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete a customer note",
			description:
				"Permanently delete one saved customer note by its ID. It can't be undone. Use it only when the user asks to delete or remove a note. If you don't have the ID, find it with list_notes.",
			inputSchema: z.object({ id: noteId }),
			outputSchema: z.object({ id: z.string(), deleted: z.literal(true) }),
			annotations: DELETES,
		},
		async ({ id }) => {
			const deleted = await deleteNote(env.NOTES, id);
			return deleted
				? answer(`Deleted note ${id}.`, { id, deleted: true })
				: failure(`Nothing was deleted. ${NOT_FOUND}`);
		},
	);

	return server;
}
