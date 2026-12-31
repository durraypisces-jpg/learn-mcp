import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";

async function ask(sql: string): Promise<Array<unknown>> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		const { rows }: { rows: Array<unknown> } = await client.query(sql);
		return rows;
	});
}

describe("first normal form", () => {
	it("gives each product of order 1080 its own row", async () => {
		expect(
			await ask(`
				SELECT product, category, unit_price::int AS price, quantity
				FROM staging.sales_1nf WHERE org_id = 'org_demo' AND order_id = 1080 ORDER BY product`),
		).toEqual([
			{ product: "Laundry Powder", category: "Household", price: 780, quantity: 10 },
			{ product: "Mango Juice", category: "Drinks", price: 280, quantity: 4 },
			{ product: "Salted Biscuits", category: "Snacks", price: 120, quantity: 5 },
		]);
	});

	it("keeps every order, and turns the 6 crowded rows into 14", async () => {
		expect(
			await ask(`
				SELECT count(*)::int AS rows, count(DISTINCT order_id)::int AS orders,
					count(*) FILTER (WHERE product LIKE '%,%')::int AS crowded
				FROM staging.sales_1nf WHERE org_id = 'org_demo'`),
		).toEqual([{ rows: 472 - 6 + 14, orders: 240, crowded: 0 }]);
	});
});

describe("second normal form", () => {
	it("stores each order and each product once", async () => {
		expect(
			await ask(`
				SELECT
					(SELECT count(*)::int FROM staging.orders_2nf WHERE org_id = 'org_demo') AS orders,
					(SELECT count(*)::int FROM staging.products_2nf WHERE org_id = 'org_demo') AS products,
					(SELECT count(*)::int FROM staging.order_lines_2nf WHERE org_id = 'org_demo') AS lines`),
		).toEqual([{ orders: 240, products: 15, lines: 480 }]);
	});

	it("knows today's price and also the price on the day of the sale", async () => {
		expect(
			await ask(`
				SELECT current_price::int AS today, unit_price::int AS paid, max(order_date) < '2026-07-01' AS old
				FROM staging.order_lines_2nf
				JOIN staging.orders_2nf USING (org_id, order_id)
				JOIN staging.products_2nf USING (org_id, product)
				WHERE org_id = 'org_demo' AND product = 'Green Tea'
				GROUP BY current_price, unit_price
				ORDER BY unit_price`),
		).toEqual([
			{ today: 495, paid: 450, old: true },
			{ today: 495, paid: 495, old: false },
		]);
	});

	it("loses no money and no row on the way", async () => {
		expect(
			await ask(`
				(SELECT * FROM staging.sales_1nf WHERE org_id = 'org_demo' EXCEPT
				SELECT org_id, order_id, order_date, customer_name, customer_email, customer_city,
					product, category, unit_price, quantity
				FROM staging.order_lines_2nf
				JOIN staging.orders_2nf USING (org_id, order_id)
				JOIN staging.products_2nf USING (org_id, product))`),
		).toEqual([]);
	});
});

describe("third normal form", () => {
	it("stores each customer once, with the newest city", async () => {
		expect(
			await ask(`
				SELECT count(*)::int AS customers,
					count(*) FILTER (WHERE name = 'City Mart' AND city = 'Multan')::int AS in_multan
				FROM customers WHERE org_id = 'org_demo'`),
		).toEqual([{ customers: 11, in_multan: 1 }]);
	});

	it("still has every order line of the sheet, at the price of its day", async () => {
		expect(
			await ask(`
				SELECT org_id, order_id, order_date, customer_name, customer_email, product, category, unit_price, quantity
				FROM staging.sales_1nf WHERE org_id = 'org_demo'
				EXCEPT
				SELECT i.org_id, i.order_id, o.order_date, c.name, c.email, p.name, g.name, i.unit_price, i.quantity
				FROM order_items AS i
				JOIN orders AS o USING (org_id, order_id)
				JOIN customers AS c USING (org_id, customer_id)
				JOIN products AS p USING (org_id, product_id)
				JOIN categories AS g USING (org_id, category_id)`),
		).toEqual([]);
		expect(
			await ask("SELECT count(*)::int AS lines FROM order_items WHERE org_id = 'org_demo'"),
		).toEqual([{ lines: 480 }]);
	});

	it("gives a new order the next free number", async () => {
		// Undone again, because other test files copy the demo company at the same time.
		const rows = await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await client.query("BEGIN");
			const added = await client.query<{ order_id: number }>(
				`INSERT INTO orders (org_id, customer_id, order_date, currency)
				SELECT 'org_demo', min(customer_id), '2026-12-29', 'PKR' FROM customers WHERE org_id = 'org_demo'
				RETURNING order_id`,
			);
			await client.query("ROLLBACK");
			return added.rows;
		});
		expect(rows).toEqual([{ order_id: 1241 }]);
	});

	it.each([
		["a quantity of zero", "UPDATE order_items SET quantity = 0", "check constraint"],
		["a product without a price", "UPDATE products SET current_price = NULL", "not-null"],
		[
			"the same email twice in one company",
			"INSERT INTO customers (org_id, name, email, city) VALUES ('org_demo', 'Copy', 'orders@citymart.example', 'Multan')",
			"unique constraint",
		],
		[
			"an order for another company's customer",
			"INSERT INTO orders (org_id, customer_id, order_date, currency) SELECT 'org_other', min(customer_id), '2026-12-29', 'PKR' FROM customers",
			"foreign key constraint",
		],
	])("refuses %s", async (_what, sql, reason) => {
		await expect(ask(sql)).rejects.toThrow(reason);
	});
});

describe("the copy for your own company", () => {
	it("has all the rows, and is made only once", async () => {
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await copyDemo(client, "org_mine");
			await expect(copyDemo(client, "org_mine")).rejects.toThrow("already has sales data");
		});
		expect(
			await ask(`
				SELECT
					(SELECT count(*)::int FROM staging.flat_sales WHERE org_id = 'org_mine') AS sheet,
					(SELECT count(*)::int FROM customers WHERE org_id = 'org_mine') AS customers,
					(SELECT count(*)::int FROM order_items WHERE org_id = 'org_mine') AS lines`),
		).toEqual([{ sheet: 472, customers: 11, lines: 480 }]);
	});

	it("can label every customer as test data, in the tables and in the sheet", async () => {
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) =>
			copyDemo(client, "org_labelled", " (test)"),
		);
		expect(
			await ask(`
				SELECT bool_and(name LIKE '% (test)') AS labelled, count(DISTINCT name)::int AS names
				FROM (SELECT org_id, name FROM customers UNION ALL
					SELECT org_id, customer_name FROM staging.flat_sales) AS all_names
				WHERE org_id = 'org_labelled'`),
		).toEqual([{ labelled: true, names: 11 }]);
		expect(
			await ask(
				"SELECT count(*)::int AS labelled FROM customers WHERE org_id = 'org_demo' AND name LIKE '%(test)'",
			),
		).toEqual([{ labelled: 0 }]);
	});
});
