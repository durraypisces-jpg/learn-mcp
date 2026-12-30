import type { Client } from "pg";

export const DEMO_COMPANY = "org_demo";

// Every table with sales data and its columns after org_id. The order matters:
// a row can only point at rows that are already there.
const TABLES = [
	[
		"staging.flat_sales",
		"row_no, order_id, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity",
	],
	["customers", "customer_id, name, email, city"],
	["categories", "category_id, name"],
	["products", "product_id, category_id, name, current_price"],
	["orders", "order_id, customer_id, order_date"],
	["order_items", "order_id, product_id, quantity, unit_price"],
] as const;

// Gives a company its own copy of the demo company's sales, all or nothing.
// The rows can keep their numbers, because the company is part of every key.
export async function copyDemo(client: Client, orgId: string): Promise<void> {
	await client.query("BEGIN");
	try {
		const { rowCount } = await client.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [
			orgId,
		]);
		if (rowCount) {
			throw new Error("This company already has sales data, so nothing was copied.");
		}
		for (const [table, columns] of TABLES) {
			await client.query(
				`INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2`,
				[orgId, DEMO_COMPANY],
			);
		}
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
