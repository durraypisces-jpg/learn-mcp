import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { questionSchema, readSales } from "../src/sales.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";

const row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
const toolResult = z.object({
	isError: z.boolean().optional(),
	content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
	structuredContent: z
		.looseObject({ rows: z.array(row).optional(), hasMore: z.boolean().optional() })
		.optional(),
});

let token: string;

async function send<T>(result: z.ZodType<T>, method: string, params: object = {}): Promise<T> {
	const response = await exports.default.fetch(mcpRequest(token, method, params));
	expect(response.status).toBe(200);
	// The answer arrives as an event stream: the JSON is on the "data:" line.
	const body = await response.text();
	const data = body.split("\n").find((line) => line.startsWith("data: "));
	const message: unknown = JSON.parse(data?.slice(6) ?? body);
	return z.object({ result }).parse(message).result;
}

async function callTool(name: string, args: object = {}) {
	const result = await send(toolResult, "tools/call", { name, arguments: args });
	return { ...result, text: result.content[0]?.text ?? "", rows: result.structuredContent?.rows };
}

async function ask(question: string, args: object = {}) {
	return callTool("answer_business_question", { question, ...args });
}

// The expected numbers, worked out here from the flat sheet and without the
// server's SQL. If both ways agree, the queries and the migrations are right.
const sheetRow = z.object({
	order_id: z.number(),
	date: z.string(),
	customer_name: z.string(),
	product: z.string(),
	unit_price: z.string(),
	quantity: z.string(),
});
type Line = { order: number; date: string; customer: string; product: string; amount: number };
let sheet: Array<Line>;

function total(lines: Array<Line>): number {
	return lines.reduce((sum, line) => sum + line.amount, 0);
}

function totalsBy(lines: Array<Line>, key: "customer" | "product"): Map<string, number> {
	const totals = new Map<string, number>();
	for (const line of lines) {
		totals.set(line[key], (totals.get(line[key]) ?? 0) + line.amount);
	}
	return new Map([...totals].toSorted(([, a], [, b]) => b - a));
}

beforeAll(async () => {
	const person = await connectNewPerson("rep@example.com");
	token = person.access;
	await withDatabase(env.DATABASE_URL, async (client) => {
		await copyDemo(client, person.orgId);
		const { rows }: { rows: Array<unknown> } = await client.query(
			"SELECT *, order_date::text AS date FROM staging.flat_sales WHERE org_id = 'org_demo'",
		);
		sheet = z
			.array(sheetRow)
			.parse(rows)
			.flatMap((typed) => {
				const prices = typed.unit_price.split(", ");
				const quantities = typed.quantity.split(", ");
				return typed.product.split(", ").map((product, index) => ({
					order: typed.order_id,
					date: typed.date,
					customer: typed.customer_name,
					product,
					amount: Number(prices[index]) * Number(quantities[index]),
				}));
			});
	});
});

it("serves nothing outside /mcp", async () => {
	expect((await exports.default.fetch("https://example.com/")).status).toBe(404);
});

it("has only tools that read", async () => {
	const { tools } = await send(
		z.object({
			tools: z.array(
				z.object({
					name: z.string(),
					annotations: z.object({ readOnlyHint: z.boolean(), destructiveHint: z.boolean() }),
				}),
			),
		}),
		"tools/list",
	);
	expect(tools.map((tool) => tool.name)).toEqual([
		"answer_business_question",
		"describe_schema",
		"compare_designs",
		"list_company_members",
	]);
	for (const { annotations } of tools) {
		expect(annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
	}
});

describe("answer_business_question", () => {
	it.each(questionSchema.options)("answers %s for the whole year", async (question) => {
		const result = await ask(question, { to: "2026-12-28" });
		expect(result.isError).toBeUndefined();
		// Everybody bought something in a whole year, so only this list is empty.
		expect(result.rows?.length === 0).toBe(question === "inactive_customers");
	});

	it("agrees with the sheet on the whole year", async () => {
		const { rows } = await ask("sales_summary");
		expect(rows).toEqual([
			expect.objectContaining({ orders: 240, customers: 11, revenue: total(sheet) }),
		]);
	});

	it("agrees with the sheet on every month", async () => {
		const { rows } = await ask("monthly_revenue");
		expect(rows).toHaveLength(12);
		for (const month of rows ?? []) {
			const lines = sheet.filter((line) => line.date.startsWith(String(month["month"])));
			expect(month["revenue"]).toBe(total(lines));
		}
	});

	it.each([
		["top_customers", "customer"],
		["top_products", "product"],
	] as const)("agrees with the sheet on %s in November", async (question, key) => {
		const { rows } = await ask(question, { from: "2026-11-01", to: "2026-11-30", limit: 50 });
		const expected = totalsBy(
			sheet.filter((line) => line.date.startsWith("2026-11")),
			key,
		);
		expect(new Map(rows?.map((found) => [found[key], found["revenue"]]))).toEqual(expected);
		expect(rows?.[0]?.["revenue"]).toBe([...expected.values()][0]);
	});

	it("includes the first and the last day of the period", async () => {
		const { rows } = await ask("sales_summary", { from: "2026-08-11", to: "2026-08-12" });
		expect(rows).toMatchObject([{ orders: 2 }]);
	});

	it("finds the customers who have stopped buying", async () => {
		const { rows } = await ask("inactive_customers", { from: "2026-12-01", to: "2026-12-31" });
		expect(rows).toContainEqual({
			customer: "Hilltop Cafe",
			city: "Murree",
			last_order: "2026-05-31",
		});
	});

	it("shows the four drinks whose price went up", async () => {
		const { rows } = await ask("price_changes");
		expect(rows).toHaveLength(4);
		expect(rows).toContainEqual({
			product: "Green Tea",
			lowest_paid: 450,
			highest_paid: 495,
			current_price: 495,
		});
	});

	it("says which days have data when a period is empty", async () => {
		const result = await ask("sales_summary", { from: "2025-04-01", to: "2025-04-30" });
		expect(result.isError).toBeUndefined();
		expect(result.text).toContain("run from 2026-01-04 to 2026-12-28");
	});

	it("says when there are more rows than the limit", async () => {
		const result = await ask("top_products", { limit: 3 });
		expect(result.rows).toHaveLength(3);
		expect(result.structuredContent?.hasMore).toBe(true);
		expect(result.text).toContain("Raise the limit");
	});

	it.each([
		["SQL instead of a question", { question: "SELECT * FROM customers" }, "sales_summary"],
		["a day in words", { question: "top_products", from: "last month" }, "YYYY-MM-DD"],
		["a day that does not exist", { question: "top_products", to: "2026-02-30" }, "YYYY-MM-DD"],
		[
			"days in the wrong order",
			{ question: "top_products", from: "2026-12-01", to: "2026-11-01" },
			"must not be after",
		],
	])("refuses %s, and says what is right", async (_, args, advice) => {
		const result = await callTool("answer_business_question", args);
		expect(result.isError).toBe(true);
		expect(result.text).toContain(advice);
	});
});

it("describes the five tables from the database itself", async () => {
	const { text } = await callTool("describe_schema");
	expect(text).toContain("order_items (480 rows)");
	expect(text).toContain("unit_price numeric NOT NULL");
	expect(text).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers");
});

function countCustomers(rows: Array<{ customers: number }>): number {
	return rows.reduce((sum, { customers }) => sum + customers, 0);
}

describe("compare_designs", () => {
	it("finds one customer too many in the spreadsheet, and says why", async () => {
		const { structuredContent, text } = await callTool("compare_designs", {
			question: "customers_by_city",
		});
		const { flat, normalized } = z
			.object({
				flat: z.array(z.object({ customers: z.number() })),
				normalized: z.array(z.object({ customers: z.number() })),
			})
			.parse(structuredContent);
		expect([countCustomers(flat), countCustomers(normalized)]).toEqual([12, 11]);
		expect(text).toContain("customer: City Mart, city: Multan");
		expect(text).toContain("customer: Hilltop Cafe, only_order: 1099");
	});

	it("shows that a cell with two products looks like a product of its own", async () => {
		const { structuredContent } = await callTool("compare_designs", {
			question: "order_lines_by_product",
		});
		expect(structuredContent).toMatchObject({
			flat: expect.arrayContaining([{ product: "Paper Towels, Mineral Water", order_lines: 4 }]),
			normalized: expect.arrayContaining([{ product: "Paper Towels", order_lines: 32 }]),
		});
	});
});

describe("when something goes wrong", () => {
	it("can't change data, even with a wrong query", async () => {
		await expect(
			readSales(env.DATABASE_URL, "org_demo", async (reader) =>
				reader.rows("DELETE FROM order_items WHERE org_id = $1"),
			),
		).rejects.toThrow("read-only transaction");
	});

	it("tells the model nothing about the database when it can't be reached", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { DATABASE_URL } = env;
		env.DATABASE_URL = "postgresql://someone:hidden-password@127.0.0.1:1/nothing";
		const result = await ask("sales_summary");
		env.DATABASE_URL = DATABASE_URL;
		expect(result.isError).toBe(true);
		expect(result.text).toContain("didn't answer");
		expect(result.text).not.toMatch(/127\.0\.0\.1|password/);
		expect(log).toHaveBeenCalled();
	});
});
