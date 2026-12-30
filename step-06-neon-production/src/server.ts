import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listMembers, memberSchema } from "./companies.ts";
import { createOrder, newOrderSchema, savedOrderSchema } from "./create-order.ts";
import type { Identity } from "./identity.ts";
import { listOrders, ordersPageSchema } from "./orders.ts";
import {
	answerQuestion,
	answerSchema,
	comparedSchema,
	compareDesigns,
	comparisonSchema,
	describeSchema,
	QUESTION_LIST,
	questionSchema,
	partSchema,
	schemaSchema,
	summarize,
	summarySchema,
} from "./sales.ts";
import { forTenant } from "./tenant.ts";
import type { TenantDb } from "./tenant.ts";

// The text is for people and for apps that show only text. The structured
// content is the same answer as data, for the model and for later widgets.
function answer<T extends object>(text: string, structuredContent: T) {
	return { content: [{ type: "text" as const, text }], structuredContent };
}

function failure(text: string) {
	return { content: [{ type: "text" as const, text }], isError: true };
}

// A database error can hold a customer's data, such as the row that was refused.
// So our logs get only its code, such as 23505 for "this key already exists".
function errorCode(error: unknown): string {
	const { code } = z.object({ code: z.string() }).catch({ code: "" }).parse(error);
	return code || (error instanceof Error ? error.name : "unknown");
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
	"This server answers questions about the user's own company's sales: revenue, orders, customers and products. Use get_sales_summary for totals and rankings, list_orders for single orders, and answer_business_question for its named questions. Never guess a number. create_order saves a new order, so use it only when the user asks for one.";

// Adds an order and never changes or deletes one. With the same request_id, a
// second call changes nothing, and that is what idempotent means.
const ADDS = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

// Called once per request, so no request can see another request's data.
export function createServer(identity: Identity): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-06", version: "3.0.0" },
		{ instructions: INSTRUCTIONS },
	);

	// The company comes from the token here, and no tool has an input for it.
	async function fromSales<T>(
		work: (db: TenantDb) => Promise<T>,
		access: "read" | "write" = "read",
	): Promise<T | null> {
		const { connectionString } = env.HYPERDRIVE;
		try {
			return await forTenant({ connectionString, orgId: identity.orgId }, work, access);
		} catch (error) {
			console.error("The sales database failed:", errorCode(error));
			return null;
		}
	}

	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Get the company's total sales in a period (revenue, orders, customers, units and average order), and the same sales split by month, product or customer. Use it for how much was sold, trends over time, and the best products or customers. Products and customers come with the highest revenue first, and months in order of time. For single orders use list_orders.",
			inputSchema: z
				.object({
					by: partSchema
						.default("month")
						.describe("How to split the total: by month, by product or by customer"),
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
					limit: z
						.int()
						.min(1)
						.max(50)
						.default(12)
						.describe("The most rows to return. The total always covers the whole period."),
				})
				.refine(({ from, to }) => !from || !to || from <= to, {
					message: "The first day (from) must not be after the last day (to).",
				}),
			outputSchema: summarySchema,
			annotations: READS,
		},
		async ({ by, from, to, limit }) => {
			// Undefined inside means "no data", and null outside means "no answer from the database".
			const result = await fromSales(async (db) => ({
				found: await summarize(db, by, { from, to }, limit),
			}));
			if (!result) {
				return failure(UNAVAILABLE);
			}
			if (!result.found) {
				return failure(NO_DATA);
			}
			const { summary, data } = result.found;
			const about = `Sales from ${summary.from} to ${summary.to}, money in Pakistani rupees (PKR).`;
			if (summary.rows.length === 0) {
				return answer(
					`${about}\nNothing was sold in this period. The orders in the database run from ${data.first} to ${data.last}.`,
					summary,
				);
			}
			const text = [about, `Total: ${lines([summary.total])}`, `By ${by}:`, lines(summary.rows)];
			if (summary.hasMore) {
				text.push(
					by === "month"
						? "These are the newest months. Raise the limit to see earlier ones."
						: "There are more rows. Raise the limit to see them.",
				);
			}
			return answer(text.join("\n"), summary);
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Answer one of a few special questions about the company's sales: slow products, inactive customers, revenue by category or city, the largest orders, and price changes. Choose the named question that fits, and give the first and last day when the user names a period. For total revenue, or sales by month, product or customer, use get_sales_summary. If nothing fits, say so instead of guessing.",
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
			const result = await fromSales(async (db) => ({
				found: await answerQuestion(db, question, { from, to }, limit),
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
		"list_orders",
		{
			title: "List orders",
			description:
				"List the company's single orders, newest first, one page at a time. Use it when the user wants to see or find orders, for example those of one customer, with one product, or from one week. The filters work together. Each order has its number, date, customer, number of different products and total. To get the next page, call again with next_cursor, and only when the user wants more. For totals and rankings use get_sales_summary, and don't add up pages.",
			inputSchema: z
				.object({
					from: day.optional().describe("The first day to include, as YYYY-MM-DD"),
					to: day.optional().describe("The last day to include, as YYYY-MM-DD"),
					customer: z
						.string()
						.trim()
						.min(1)
						.max(100)
						.optional()
						.describe("Part of the customer's name, such as mart. Capital letters don't matter."),
					product: z
						.string()
						.trim()
						.min(1)
						.max(100)
						.optional()
						.describe(
							"Part of a product's name, such as tea. Finds orders that contain it. The total is still that of the whole order.",
						),
					limit: z.int().min(1).max(50).default(20).describe("How many orders on one page"),
					cursor: z
						.string()
						.max(1000)
						.optional()
						.describe(
							"next_cursor from the last page, unchanged. It remembers the filters, so leave them out.",
						),
				})
				.refine(({ from, to }) => !from || !to || from <= to, {
					message: "The first day (from) must not be after the last day (to).",
				}),
			outputSchema: ordersPageSchema,
			annotations: READS,
		},
		async ({ cursor, limit, ...filters }) => {
			const page = await fromSales(async (db) => listOrders(db, filters, cursor, limit));
			if (!page) {
				return failure(UNAVAILABLE);
			}
			if (page === "bad cursor") {
				return failure(
					"This cursor is not valid. Call list_orders again without a cursor to start at the first page.",
				);
			}
			if (page === "other filters") {
				return failure(
					"This cursor belongs to a list with other filters. For the next page, give only the cursor. For a new list, give only the filters.",
				);
			}
			if (page.matching_orders === 0) {
				return answer("No orders match. Tell the user which filters you used.", page);
			}
			const text = [
				`${page.matching_orders} orders match, and this page has ${page.orders.length}, newest first. Money in Pakistani rupees (PKR).`,
				lines(page.orders),
				page.next_cursor
					? `There are more. For the next page, call list_orders with cursor: ${page.next_cursor}`
					: "This is the last page.",
			];
			return answer(text.join("\n"), page);
		},
	);

	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Save a new order for one of the company's customers. Use it only when the user clearly asks to place or record an order, and give only what the user said. The server takes the prices from the product list, and sets the order number, today's date and the total, so never promise another price or date. If a name is unknown or unclear, nothing is saved, and the answer says what to ask the user. An order can't be changed or deleted here.",
			inputSchema: newOrderSchema,
			outputSchema: savedOrderSchema,
			annotations: ADDS,
		},
		async (order) => {
			const saved = await fromSales(async (db) => createOrder(db, order), "write");
			if (!saved) {
				return failure(
					"The sales database didn't answer, so the order may or may not be saved. Call create_order once more with exactly the same input and the same request_id: it can't be saved twice. If it fails again, tell the user that you don't know whether the order was saved, and that they can check it with list_orders later.",
				);
			}
			if ("problem" in saved) {
				return failure(saved.problem);
			}
			const text = [
				saved.already_saved
					? `Order ${saved.order_id} was already saved by an earlier call, and nothing was added now.`
					: `Order ${saved.order_id} is saved.`,
				`customer: ${saved.customer}, date: ${saved.date}, total: ${saved.total}, money in Pakistani rupees (PKR).`,
				lines(saved.lines),
			];
			return answer(text.join("\n"), saved);
		},
	);

	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Show the tables of the sales database, with their columns, keys and rules, and how many rows the company has in each. Use it when the user asks how the data is stored or how the tables are connected. For numbers about sales, use get_sales_summary.",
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
			const compared = await fromSales(async (db) => compareDesigns(db, question));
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
				"List the people in the user's own company, with each one's name, email and role (admin or member). Use it when the user asks who works in the company or who has access. Only a company admin may use it. For the company's customers, use get_sales_summary.",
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
