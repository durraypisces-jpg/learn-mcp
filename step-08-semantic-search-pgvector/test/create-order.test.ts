import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { savedOrderSchema } from "../src/create-order.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

const messageSchema = z.object({
	result: z.object({
		isError: z.boolean().optional(),
		content: z.array(z.object({ text: z.string() })),
		structuredContent: z.unknown().optional(),
	}),
});

let sara: Person;
let bilal: Person;

async function call(args: object, token = sara.access, name = "create_order") {
	const response = await exports.default.fetch(
		mcpRequest(token, "tools/call", { name, arguments: args }),
	);
	const body = await response.text();
	const data = body.split("\n").find((line) => line.startsWith("data: "));
	const { result } = messageSchema.parse(JSON.parse(data?.slice(6) ?? body));
	return { ...result, text: result.content[0]?.text ?? "" };
}

function newOrder(changes: object = {}) {
	return {
		customer: "Bismillah Foods",
		lines: [
			{ product: "Green Tea", quantity: 10 },
			{ product: "Basmati Rice", quantity: 5 },
		],
		request_id: crypto.randomUUID(),
		...changes,
	};
}

async function save(order: object, token = sara.access) {
	const result = await call(order, token);
	expect(result.isError, result.text).toBeFalsy();
	return savedOrderSchema.parse(result.structuredContent);
}

async function asOwner(sql: string, values: Array<string> = []): Promise<Array<unknown>> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		const { rows }: { rows: Array<unknown> } = await client.query(sql, values);
		return rows;
	});
}

// How many orders and order lines the company has, to see that nothing was added.
async function count({ orgId }: Person) {
	const [found] = await asOwner(
		`SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
			(SELECT count(*)::int FROM order_items WHERE org_id = $1) AS lines`,
		[orgId],
	);
	return z.object({ orders: z.number(), lines: z.number() }).parse(found);
}

beforeAll(async () => {
	sara = await connectNewPerson("sara.orders@example.com");
	bilal = await connectNewPerson("bilal.orders@example.com");
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, sara.orgId);
		await copyDemo(client, bilal.orgId);
		await client.query(
			"UPDATE customers SET name = 'Secret Shop' WHERE org_id = $1 AND name = 'City Mart'",
			[bilal.orgId],
		);
	});
});

describe("create_order", () => {
	it("saves the order with the prices, number, day and total from the server", async () => {
		const prices = z.array(z.object({ name: z.string(), price: z.number() })).parse(
			await asOwner(
				`SELECT name, current_price::float8 AS price FROM products
					WHERE org_id = $1 AND name IN ('Green Tea', 'Basmati Rice') ORDER BY name`,
				[sara.orgId],
			),
		);
		const [rice, tea] = prices.map(({ price }) => price);
		const [last] = await asOwner("SELECT max(order_id) AS id FROM orders WHERE org_id = $1", [
			sara.orgId,
		]);
		// A price from the caller is not a part of the input, so it changes nothing.
		const saved = await save(
			newOrder({ unit_price: 1, total: 1, order_id: 7, date: "2020-01-01" }),
		);
		expect(saved).toEqual({
			order_id: z.object({ id: z.number() }).parse(last).id + 1,
			date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }),
			customer: "Bismillah Foods",
			currency: "PKR",
			lines: [
				{ product: "Basmati Rice", quantity: 5, unit_price: rice, amount: 5 * (rice ?? 0) },
				{ product: "Green Tea", quantity: 10, unit_price: tea, amount: 10 * (tea ?? 0) },
			],
			total: 10 * (tea ?? 0) + 5 * (rice ?? 0),
			already_saved: false,
		});
		const { text } = await call({ customer: "Bismillah" }, sara.access, "list_orders");
		expect(text).toContain(`order_id: ${saved.order_id}`);
	});

	it("doesn't mind capital letters and spaces, and takes the customer's email too", async () => {
		expect(await save(newOrder({ customer: "  bismillah FOODS " }))).toMatchObject({
			customer: "Bismillah Foods",
		});
		const [row] = await asOwner(
			"SELECT email FROM customers WHERE org_id = $1 AND name = 'Bismillah Foods'",
			[sara.orgId],
		);
		const { email } = z.object({ email: z.string() }).parse(row);
		expect(await save(newOrder({ customer: email }))).toMatchObject({
			customer: "Bismillah Foods",
		});
	});

	it("may also be used by a member who is no admin", async () => {
		const omar = await connectNewPerson("omar.orders@example.com");
		await addMember(sara.orgId, omar.userId, "member");
		const { access } = await connectTo(omar.browser, sara.orgId);
		expect(await save(newOrder(), access)).toMatchObject({ already_saved: false });
	});

	it.each([
		["an unknown customer", { customer: "Bismillah Traders" }, "Similar names: Bismillah Foods"],
		["an unknown product", { lines: [{ product: "Herbal Tea", quantity: 1 }] }, "Green Tea"],
		[
			"a product given twice",
			{
				lines: [
					{ product: "Basmati Rice", quantity: 1 },
					{ product: "basmati rice", quantity: 2 },
				],
			},
			"more than once",
		],
		[
			"one good and one unknown product",
			{
				lines: [
					{ product: "Basmati Rice", quantity: 1 },
					{ product: "Unicorn", quantity: 1 },
				],
			},
			'no product "Unicorn"',
		],
		["no products", { lines: [] }, "lines"],
		["half a unit", { lines: [{ product: "Basmati Rice", quantity: 0.5 }] }, "quantity"],
		["a negative quantity", { lines: [{ product: "Basmati Rice", quantity: -5 }] }, "quantity"],
		["no request ID", { request_id: undefined }, "request_id"],
	])("refuses %s, says why, and saves nothing", async (_what, changes, advice) => {
		const before = await count(sara);
		const result = await call(newOrder(changes));
		expect(result.isError).toBe(true);
		expect(result.text).toContain(advice);
		expect(await count(sara)).toEqual(before);
	});

	it("asks which one when two customers have the same name", async () => {
		await asOwner(
			`INSERT INTO customers (org_id, name, email, city)
			VALUES ($1, 'Twin Store', 'one@twin.example', 'Lahore'), ($1, 'Twin Store', 'two@twin.example', 'Quetta')`,
			[sara.orgId],
		);
		const result = await call(newOrder({ customer: "Twin Store" }));
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Twin Store in Quetta (two@twin.example)");
	});
});

describe("the same call again", () => {
	it("gives back the first order, and adds nothing", async () => {
		const order = newOrder();
		const first = await save(order);
		const before = await count(sara);
		expect(await save(order)).toEqual({ ...first, already_saved: true });
		expect(await count(sara)).toEqual(before);
	});

	it("saves one order when both calls arrive at the same moment", async () => {
		const order = newOrder();
		const before = await count(sara);
		const [one, two] = await Promise.all([save(order), save(order)]);
		expect(one.order_id).toBe(two.order_id);
		expect(one.already_saved).not.toBe(two.already_saved);
		expect((await count(sara)).orders).toBe(before.orders + 1);
	});

	it("saves two orders when the user really wants the same thing twice", async () => {
		const first = await save(newOrder());
		expect((await save(newOrder())).order_id).toBe(first.order_id + 1);
	});

	it("refuses an old request ID for a different order", async () => {
		const order = newOrder();
		await save(order);
		const before = await count(sara);
		const result = await call({ ...order, lines: [{ product: "Basmati Rice", quantity: 6 }] });
		expect(result.isError).toBe(true);
		expect(result.text).toContain("different order");
		expect(await count(sara)).toEqual(before);
	});
});

describe("when saving fails halfway", () => {
	it("keeps nothing of the order, and tells the model how to try again safely", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		log.mockClear();
		// The order itself can be saved, and its second line can't.
		await asOwner("ALTER TABLE order_items ADD CONSTRAINT on_purpose CHECK (quantity <> 7777)");
		const order = newOrder({
			lines: [
				{ product: "Basmati Rice", quantity: 1 },
				{ product: "Green Tea", quantity: 7777 },
			],
		});
		const before = await count(sara);
		const result = await call(order);
		await asOwner("ALTER TABLE order_items DROP CONSTRAINT on_purpose");
		expect(result.isError).toBe(true);
		expect(result.text).toContain("the same request_id");
		expect(await count(sara)).toEqual(before);
		// 23514 is Postgres's code for a broken CHECK. The log has no data of the customer.
		expect(log.mock.calls).toEqual([["The sales database failed:", "23514", expect.anything()]]);
		// The same call works once the problem is gone.
		expect(await save(order)).toMatchObject({ already_saved: false });
	});
});

describe("two companies", () => {
	it("can use the same request ID, and each gets its own order", async () => {
		const order = newOrder();
		const before = await count(bilal);
		await save(order);
		expect(await count(bilal)).toEqual(before);
		expect(await save(order, bilal.access)).toMatchObject({ already_saved: false });
	});

	it("can't learn that a customer exists in the other one", async () => {
		const real = await call(newOrder({ customer: "Secret Shop" }));
		const invented = await call(newOrder({ customer: "Hidden Shop" }));
		expect(real.isError).toBe(true);
		expect(real.text.replace("Secret", "Hidden")).toBe(invented.text);
	});

	it("each count their own orders, so a number tells nothing about the other one", async () => {
		const mine = await save(newOrder());
		await save(newOrder(), bilal.access);
		expect((await save(newOrder())).order_id).toBe(mine.order_id + 1);
	});
});
