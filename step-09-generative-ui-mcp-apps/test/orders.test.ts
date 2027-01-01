import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { ordersPageSchema } from "../src/shapes.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";

type Page = z.infer<typeof ordersPageSchema>;
type Order = Page["orders"][number];

const messageSchema = z.object({
	result: z.object({
		isError: z.boolean().optional(),
		content: z.array(z.object({ text: z.string() })),
		structuredContent: z.unknown().optional(),
	}),
});

let token: string;
let orgId: string;
// Every order of the company, worked out from the old spreadsheet without the server's SQL.
let expected: Array<Order & { names: Array<string> }>;

async function call(args: object) {
	const response = await exports.default.fetch(
		mcpRequest(token, "tools/call", { name: "list_orders", arguments: args }),
	);
	const body = await response.text();
	const data = body.split("\n").find((line) => line.startsWith("data: "));
	const { result } = messageSchema.parse(JSON.parse(data?.slice(6) ?? body));
	return { ...result, text: result.content[0]?.text ?? "" };
}

async function list(args: object = {}): Promise<Page> {
	const result = await call(args);
	expect(result.isError, result.text).toBeFalsy();
	return ordersPageSchema.parse(result.structuredContent);
}

// Follows next_cursor to the end, as Claude does when the user keeps asking for more.
async function listAll(args: object): Promise<Array<Order>> {
	const orders: Array<Order> = [];
	let page = await list(args);
	orders.push(...page.orders);
	while (page.next_cursor !== null) {
		page = await list({ cursor: page.next_cursor, limit: 50 });
		orders.push(...page.orders);
	}
	return orders;
}

function withoutNames(orders: typeof expected): Array<Order> {
	return orders.map(({ names: _names, ...order }) => order);
}

beforeAll(async () => {
	const person = await connectNewPerson("pages@example.com");
	token = person.access;
	orgId = person.orgId;
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, orgId);
		const { rows } = await client.query<Record<string, string>>(
			`SELECT order_id::text, order_date::text, customer_name, product, unit_price, quantity
			FROM staging.flat_sales WHERE org_id = $1`,
			[orgId],
		);
		const orders = new Map<number, (typeof expected)[number]>();
		for (const row of rows) {
			const id = Number(row["order_id"]);
			const order = orders.get(id) ?? {
				order_id: id,
				date: row["order_date"] ?? "",
				customer: row["customer_name"] ?? "",
				products: 0,
				total: 0,
				names: [],
			};
			const prices = row["unit_price"]?.split(", ") ?? [];
			const quantities = row["quantity"]?.split(", ") ?? [];
			for (const [index, name] of (row["product"]?.split(", ") ?? []).entries()) {
				order.products += 1;
				order.total += Number(prices[index]) * Number(quantities[index]);
				order.names.push(name);
			}
			orders.set(id, order);
		}
		expected = [...orders.values()].toSorted(
			(a, b) => b.date.localeCompare(a.date) || b.order_id - a.order_id,
		);
	});
});

describe("list_orders", () => {
	it("gives the 20 newest orders first, and says how many there are", async () => {
		const page = await list();
		expect(page.matching_orders).toBe(expected.length);
		expect(page.orders).toEqual(withoutNames(expected.slice(0, 20)));
		expect(page.next_cursor).not.toBeNull();
	});

	it("shows every order exactly once, page after page", async () => {
		expect(await listAll({ limit: 37 })).toEqual(withoutNames(expected));
	});

	it("has no next page when the last page is exactly full", async () => {
		const [newest] = expected;
		const sameDay = expected.filter((order) => order.date === newest?.date);
		const page = await list({ from: newest?.date, limit: sameDay.length });
		expect(page.orders).toHaveLength(sameDay.length);
		expect(page.next_cursor).toBeNull();
	});

	it("filters by days, customer and product together, on every page", async () => {
		const wanted = expected.filter(
			(order) =>
				order.date >= "2026-03-01" &&
				order.date <= "2026-10-31" &&
				order.customer.toLowerCase().includes("mart") &&
				order.names.some((name) => name.toLowerCase().includes("tea")),
		);
		expect(wanted.length).toBeGreaterThan(3);
		const filters = { from: "2026-03-01", to: "2026-10-31", customer: "MART", product: "tea" };
		expect(await listAll({ ...filters, limit: 2 })).toEqual(withoutNames(wanted));
	});

	it("puts the largest of all orders first, and not only of one page", async () => {
		const bySize = expected.toSorted((a, b) => b.total - a.total || b.order_id - a.order_id);
		// Otherwise this test would pass without any sorting by the server.
		expect(expected.slice(0, 20)).not.toContain(bySize[0]);
		expect(await listAll({ sort: "largest", limit: 37 })).toEqual(withoutNames(bySize));

		const marts = bySize.filter((order) => order.customer.toLowerCase().includes("mart"));
		expect(await listAll({ sort: "largest", customer: "mart", limit: 7 })).toEqual(
			withoutNames(marts),
		);
		expect((await call({ sort: "largest" })).text).toContain("largest total first");
	});

	it("says which filters it used, so that the table can sort the same orders", async () => {
		const first = await list({ customer: "mart", sort: "largest", limit: 1 });
		expect(first.filters).toEqual({ customer: "mart", sort: "largest" });
		expect((await list({ cursor: first.next_cursor })).filters).toEqual(first.filters);
	});

	it("doesn't skip or repeat an order when a new one arrives between two pages", async () => {
		const first = await list({ limit: 5 });
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await client.query(
				`INSERT INTO orders (org_id, order_id, customer_id, order_date, currency)
				SELECT org_id, 900001, customer_id, '2027-01-01', 'PKR' FROM customers WHERE org_id = $1 LIMIT 1`,
				[orgId],
			);
		});
		const second = await list({ cursor: first.next_cursor, limit: 5 });
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await client.query("DELETE FROM orders WHERE org_id = $1 AND order_id = 900001", [orgId]);
		});
		expect(second.orders).toEqual(withoutNames(expected.slice(5, 10)));
	});

	it("treats signs such as % and ' as normal letters", async () => {
		for (const customer of ["%", "_", "' OR 1=1 --"]) {
			expect((await list({ customer })).matching_orders).toBe(0);
		}
	});

	it("says so when nothing matches", async () => {
		const result = await call({ customer: "Nobody" });
		expect(result.text).toContain("No orders match");
	});

	it("refuses a cursor that is broken, or that belongs to other filters", async () => {
		expect(await call({ cursor: "made-up" })).toMatchObject({ isError: true });
		const { next_cursor: cursor } = await list({ customer: "mart", limit: 1 });
		const mixed = await call({ cursor, customer: "cafe" });
		expect(mixed.isError).toBe(true);
		expect(mixed.text).toContain("other filters");
		expect(await call({ cursor, sort: "largest" })).toMatchObject({ isError: true });
		expect((await list({ cursor, customer: "mart" })).orders).not.toHaveLength(0);
	});

	it.each([
		{ limit: 51 },
		{ limit: 0 },
		{ from: "last week" },
		{ from: "2026-12-01", to: "2026-11-01" },
	])("refuses %o before it asks the database", async (args) => {
		expect(await call(args)).toMatchObject({ isError: true });
	});

	it("keeps a full page small enough for the model", async () => {
		const { text } = await call({ limit: 50 });
		expect(text.length).toBeLessThan(8000);
	});
});
