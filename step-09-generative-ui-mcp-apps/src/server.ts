import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { answer, failure, READS, UNAVAILABLE } from "./answers.ts";
import type { Auth } from "./auth.ts";
import { registerCompanyTools } from "./company-tools.ts";
import { createOrder, newOrderSchema } from "./create-order.ts";
import { openFormSchema, readOrderChoices } from "./order-form.ts";
import { listOrders } from "./orders.ts";
import {
	answerQuestion,
	answerSchema,
	comparedSchema,
	compareDesigns,
	comparisonSchema,
	describeSchema,
	QUESTION_LIST,
	questionSchema,
	schemaSchema,
	summarize,
} from "./sales.ts";
import type { Embedder } from "./embed.ts";
import type { AskSales } from "./sales-database.ts";
import { registerPolicyTools } from "./policy-tools.ts";
import { registerSearchTools } from "./search-tools.ts";
import {
	filtersSchema,
	orderChoicesSchema,
	orderFormSchema,
	ordersPageSchema,
	partSchema,
	savedOrderSchema,
	summarySchema,
} from "./shapes.ts";
import type { Caller } from "./tenant-context.ts";
import {
	FOR_PAGES_ONLY,
	ORDER_FORM,
	ORDERS_TABLE,
	SALES_CHART,
	registerWidgets,
	shownBy,
} from "./widgets.ts";

const NO_DATA =
	"This company has no sales data yet. Tell the user that their sales must be loaded first. Trying again won't help.";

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

const INSTRUCTIONS =
	"This server answers questions about the user's own company's sales: revenue, orders, customers and products, and about its policies. Use get_sales_summary for how sales went, totals and rankings: it shows a chart. Use list_orders to look at single orders: it shows a table. Use answer_business_question for its named questions. Never guess a number. Some apps show a screen and others only your words, so always say the main answer in a sentence or two, and don't repeat every row. For what the company allows or how it does something, use search_sales_policy, and name the document and line. To find a product by its description, use find_products. When the user wants to enter an order and hasn't named everything in it, use open_order_form: it shows a form and saves nothing. create_order saves a new order, and add_policy_document saves a policy for the whole company, so use them only when the user asks for it.";

// Adds an order and never changes or deletes one. With the same request_id, a
// second call changes nothing, and that is what idempotent means.
const ADDS = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

// Called once per request, so no request can see another request's data. Both
// parts come from the signed-in user's token, and no tool has an input for them.
export function createServer(
	caller: Caller,
	fromSales: AskSales,
	auth: Auth,
	embedder: Embedder,
): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-09", version: "3.0.0" },
		{ instructions: INSTRUCTIONS },
	);

	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				'Get the company\'s total sales in a period (revenue, orders, customers, units and average order), and the same sales split by month, product or customer, as a bar chart in apps that can show one. Use it when the user asks how sales went, such as "Show me November\'s sales", and for how much was sold, trends over time, and the best products or customers. Products and customers come with the highest revenue first, and months in order of time. To look at the orders themselves, such as "Show me November\'s orders", use list_orders.',
			inputSchema: z
				.object({
					by: partSchema
						.default("month")
						.describe(
							"How to split the total. Use month for a trend over several months. For one month or less, use product, or customer if the user asks about customers, because month would give only one bar.",
						),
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
			_meta: shownBy(SALES_CHART),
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
			const about = `Sales from ${summary.from} to ${summary.to}, money in ${summary.currency}.`;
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
				"Answer one of a few special questions about the company's sales: slow products, inactive customers, revenue by category or city, the largest orders, and price changes. Choose the named question that fits, and give the first and last day when the user names a period. For total revenue, or sales by month, product or customer, use get_sales_summary. To show the largest orders as a list to look through, use list_orders with sort largest. If nothing fits, say so instead of guessing.",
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
			const about = `${question}, ${found.from} to ${found.to}, money in ${found.currency}.`;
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
				"List the company's single orders, one page at a time, newest first or largest first, as a table in apps that can show one. Use it when the user wants to look at, check or find the orders themselves, for example those of one customer, with one product, or from one week. The filters work together. Each order has its number, date, customer, number of different products and total. To get the next page, call again with next_cursor, and only when the user wants more. For how sales went, totals and rankings use get_sales_summary, and don't add up pages.",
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
					sort: filtersSchema.shape.sort.describe(
						"largest puts the orders with the highest total first, out of all that match. Leave it out for newest first.",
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
			_meta: shownBy(ORDERS_TABLE),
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
				`${page.matching_orders} orders match, and this page has ${page.orders.length}, ${page.filters.sort === "largest" ? "largest total" : "newest"} first. Money in ${page.currency}.`,
				lines(page.orders),
				page.next_cursor
					? `There are more. For the next page, call list_orders with cursor: ${page.next_cursor}`
					: "This is the last page.",
			];
			return answer(text.join("\n"), page);
		},
	);

	server.registerTool(
		"open_order_form",
		{
			title: "Open the order form",
			description:
				"Show a form in the chat in which the user enters a new order and saves it themselves. Use it when the user wants to enter or start an order, and hasn't given the customer and every product with its quantity. Give what they already said, and the form starts with it. This tool saves nothing: the order is saved only when the user presses the button in the form, so never say that an order was saved because the form is open.",
			inputSchema: openFormSchema,
			outputSchema: orderFormSchema,
			annotations: READS,
			_meta: shownBy(ORDER_FORM),
		},
		async ({ customer, lines: wanted }) =>
			answer(
				[
					"The order form is ready, and nothing is saved yet. The user fills it in and presses the button to save.",
					customer && `It starts with the customer ${customer}.`,
					wanted.length > 0 &&
						`It starts with: ${wanted.map((line) => `${line.product} (${line.quantity ?? "no quantity yet"})`).join(", ")}.`,
					"If this app shows no form, ask the user for the customer, the products and the quantities, and then use create_order.",
				]
					.filter(Boolean)
					.join("\n"),
				{
					request_id: crypto.randomUUID(),
					customer: customer ?? null,
					lines: wanted.map(({ product, quantity = null }) => ({ product, quantity })),
				},
			),
	);

	// Only the form calls this one. That keeps a long list out of the chat, but it
	// protects nothing, so the tool checks the person and the company like any other.
	server.registerTool(
		"list_order_choices",
		{
			title: "List customers and products for the form",
			description:
				"Give the order form the company's customers, and its products with today's prices. Only the form needs it.",
			inputSchema: z.object({}),
			outputSchema: orderChoicesSchema,
			annotations: READS,
			_meta: FOR_PAGES_ONLY,
		},
		async () => {
			const choices = await fromSales(readOrderChoices);
			return choices
				? answer(
						`${choices.customers.length} customers and ${choices.products.length} products for the order form.`,
						choices,
					)
				: failure(UNAVAILABLE);
		},
	);

	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Save a new order for one of the company's customers. Use it only when the user clearly asks to place or record an order and has named the customer and every product with its quantity, and give only what the user said. If something is missing, use open_order_form. The server takes the prices from the product list, and sets the order number, today's date and the total, so never promise another price or date. If a name is unknown or unclear, nothing is saved, and the answer says what to ask the user. An order can't be changed or deleted here.",
			inputSchema: newOrderSchema,
			outputSchema: savedOrderSchema,
			annotations: ADDS,
		},
		async (order) => {
			let started = false;
			const saved = await fromSales(async (db) => {
				started = true;
				return createOrder(db, order);
			}, "write");
			if (!saved && !started) {
				return failure(
					"The company's sales database is not available right now, so the order was not saved. Tell the user this, and that they can try again in a few minutes. Then use the same request_id.",
				);
			}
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
				`customer: ${saved.customer}, date: ${saved.date}, total: ${saved.total}, money in ${saved.currency}.`,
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

	registerWidgets(server);
	registerSearchTools(server, fromSales, embedder);
	registerPolicyTools(server, caller, fromSales, embedder);
	registerCompanyTools(server, caller, fromSales, auth);
	return server;
}
