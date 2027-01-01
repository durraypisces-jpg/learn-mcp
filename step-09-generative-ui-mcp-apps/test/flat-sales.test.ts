import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { withDatabase } from "../src/db.ts";

// Other test files copy the demo company into companies of their own at the same
// time, in the same database. So these tests look only at org_demo.
async function ask(sql: string): Promise<Array<unknown>> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		const { rows }: { rows: Array<unknown> } = await client.query(sql);
		return rows;
	});
}

describe("the flat spreadsheet", () => {
	it("holds a year of orders for the demo company", async () => {
		expect(
			await ask(`
				SELECT count(*)::int AS rows, count(DISTINCT order_id)::int AS orders,
					min(order_date)::text AS first, max(order_date)::text AS last, min(org_id) AS org
				FROM staging.flat_sales WHERE org_id = 'org_demo'`),
		).toEqual([
			{ rows: 472, orders: 240, first: "2026-01-04", last: "2026-12-28", org: "org_demo" },
		]);
	});

	it("has six rows with several products in one cell", async () => {
		expect(
			await ask(`SELECT count(*)::int AS rows FROM staging.flat_sales
				WHERE org_id = 'org_demo' AND product LIKE '%,%'`),
		).toEqual([{ rows: 6 }]);
	});

	it("gives only City Mart two cities", async () => {
		expect(
			await ask(`
				SELECT customer_name, array_agg(DISTINCT customer_city) AS cities
				FROM staging.flat_sales WHERE org_id = 'org_demo'
				GROUP BY customer_name
				HAVING count(DISTINCT customer_city) > 1`),
		).toEqual([{ customer_name: "City Mart", cities: ["Karachi", "Multan"] }]);
	});

	it("can't hold a product that nobody has bought", async () => {
		await expect(
			ask(`
				INSERT INTO staging.flat_sales (org_id, row_no, product, category, unit_price)
				VALUES ('org_demo', 9999, 'Honey', 'Food', '950')`),
		).rejects.toThrow("null value in column");
	});

	it("knows Hilltop Cafe from one row only", async () => {
		expect(
			await ask(`
				SELECT order_id FROM staging.flat_sales WHERE org_id = 'org_demo' AND customer_name = 'Hilltop Cafe'`),
		).toEqual([{ order_id: 1099 }]);
	});
});
