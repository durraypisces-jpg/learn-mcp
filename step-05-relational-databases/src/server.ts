import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listMembers, memberSchema } from "./companies.ts";
import type { Identity } from "./identity.ts";
import {
	answerQuestion,
	answerSchema,
	comparedSchema,
	compareDesigns,
	comparisonSchema,
	describeSchema,
	QUESTION_LIST,
	questionSchema,
	readSales,
	schemaSchema,
} from "./sales.ts";
import type { SalesReader } from "./sales.ts";

// The text is for people and for apps that show only text. The structured
// content is the same answer as data, for the model and for later widgets.
function answer<T extends object>(text: string, structuredContent: T) {
	return { content: [{ type: "text" as const, text }], structuredContent };
}

function failure(text: string) {
	return { content: [{ type: "text" as const, text }], isError: true };
}

const NO_DATA =
	"This company has no sales data yet. Tell the user that their sales must be loaded first. Trying again won't help.";

const UNAVAILABLE =
	"The sales database didn't answer. Try once more. If it fails again, tell the user that sales data is not available right now, and don't guess the numbers.";

// One line for each row, such as "customer: City Mart, revenue: 512000".
function lines(rows: Array<Record<string, string | number | null>>): string {
	return rows
		.map((row) =>
			Object.entries(row)
				.map(([name, value]) => `${name}: ${value ?? "none"}`)
				.join(", "),
		)
		.join("\n");
}

// A day is text such as 2026-11-30, and must exist in the calendar.
const day = z.iso.date(
	"Give a real calendar date as YYYY-MM-DD, such as 2026-11-30, not words such as last month.",
);

// Hints about side effects. Apps use them to decide when to ask the user first.
// openWorldHint is false because the tools touch only our own databases.
const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const INSTRUCTIONS =
	"This server answers questions about the user's own company's sales: revenue, orders, customers and products. Use answer_business_question for them, and never guess a number.";

// Called once per request, so no request can see another request's data.
export function createServer(identity: Identity): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-05", version: "3.0.0" },
		{ instructions: INSTRUCTIONS },
	);

	// The company comes from the token here, and no tool has an input for it.
	// The real error goes to our logs, because it can hold details of the database.
	async function fromSales<T>(work: (reader: SalesReader) => Promise<T>): Promise<T | null> {
		try {
			return await readSales(env.DATABASE_URL, identity.orgId, work);
		} catch (error) {
			console.error("Reading sales failed:", error);
			return null;
		}
	}

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Answer a question about the company's sales with exact numbers from its database. Use it for revenue, orders, best or slow products, best or inactive customers, categories, cities and price changes. Choose the named question that fits, and give the first and last day when the user names a period. If no named question fits, say so instead of guessing.",
			inputSchema: z
				.object({
					question: questionSchema.describe(`Which question to answer. ${QUESTION_LIST}`),
					from: day
						.optional()
						.describe(
							"The first day to include, as YYYY-MM-DD. For last month, give the first day of that month. Leave it out to start at the first order.",
						),
					to: day
						.optional()
						.describe(
							"The last day to include, as YYYY-MM-DD. For last month, give the last day of that month. Leave it out to end at the newest order.",
						),
					limit: z.int().min(1).max(50).default(12).describe("The most rows to return"),
				})
				.refine(({ from, to }) => !from || !to || from <= to, {
					message: "The first day (from) must not be after the last day (to).",
				}),
			outputSchema: answerSchema,
			annotations: READS,
		},
		async ({ question, from, to, limit }) => {
			// Undefined inside means "no data", and null outside means "no answer from the database".
			const result = await fromSales(async (reader) => ({
				found: await answerQuestion(reader, question, { from, to }, limit),
			}));
			if (!result) {
				return failure(UNAVAILABLE);
			}
			if (!result.found) {
				return failure(NO_DATA);
			}
			const { answer: found, data } = result.found;
			const about = `${question}, ${found.from} to ${found.to}, money in Pakistani rupees (PKR).`;
			const text = [
				about,
				found.rows.length > 0
					? lines(found.rows)
					: `Nothing found in this period. The orders in the database run from ${data.first} to ${data.last}.`,
			];
			if (found.hasMore) {
				text.push("There are more rows. Raise the limit to see them.");
			}
			return answer(text.join("\n"), found);
		},
	);

	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Show the tables of the sales database, with their columns, keys and rules, and how many rows the company has in each. Use it when the user asks how the data is stored or how the tables are connected. For numbers about sales, use answer_business_question.",
			inputSchema: z.object({}),
			outputSchema: schemaSchema,
			annotations: READS,
		},
		async () => {
			const schema = await fromSales(describeSchema);
			if (!schema) {
				return failure(UNAVAILABLE);
			}
			const text = schema.tables.map(({ table, purpose, rows, columns, rules }) =>
				[
					`${table} (${rows} rows): ${purpose}`,
					`  columns: ${columns.join(", ")}`,
					`  rules: ${rules.join("; ")}`,
				].join("\n"),
			);
			return answer(text.join("\n"), schema);
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare the spreadsheet with the database",
			description:
				"Ask the same question of the old flat spreadsheet and of the normalized tables, and show where the answers differ and which problems the spreadsheet has. Use it when the user asks why the spreadsheet was wrong, for example why a customer had two cities, or why the data was split into tables.",
			inputSchema: z.object({
				question: comparisonSchema.describe(
					"customers_by_city: how many customers are in each city; order_lines_by_product: how many order lines each product has",
				),
			}),
			outputSchema: comparedSchema,
			annotations: READS,
		},
		async ({ question }) => {
			const compared = await fromSales(async (reader) => compareDesigns(reader, question));
			if (!compared) {
				return failure(UNAVAILABLE);
			}
			if (compared.flat.length === 0) {
				return failure(NO_DATA);
			}
			const { anomalies } = compared;
			return answer(
				[
					`${question}, from the flat spreadsheet:`,
					lines(compared.flat),
					`${question}, from the normalized tables:`,
					lines(compared.normalized),
					"Problems in the spreadsheet:",
					"Customers with several cities, because only the new rows got the new city:",
					lines(anomalies.customersWithSeveralCities) || "none",
					"Cells that hold several products:",
					lines(anomalies.cellsWithSeveralProducts) || "none",
					"Customers whose details disappear if their only order is deleted:",
					lines(anomalies.customersLostIfOneOrderIsDeleted) || "none",
					"Also, a product that nobody has bought can't be stored, because every row needs an order.",
				].join("\n"),
				compared,
			);
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the people in the user's own company, with each one's name, email and role (admin or member). Use it when the user asks who works in the company or who has access. Only a company admin may use it. For the company's customers, use answer_business_question.",
			inputSchema: z.object({}),
			outputSchema: z.object({ members: z.array(memberSchema) }),
			annotations: READS,
		},
		async () => {
			// Hiding the tool would not protect it, so the check is here, in the call.
			if (identity.role !== "admin") {
				return failure(
					"403 Forbidden: only an admin of this company can list its members. Tell the user to ask their company's admin. Trying again won't help.",
				);
			}
			const members = await listMembers(env.AUTH_DB, identity.orgId);
			const people = members.map(({ name, email, role }) => `${name} (${email}): ${role}`);
			return answer(people.join("\n"), { members });
		},
	);

	return server;
}
