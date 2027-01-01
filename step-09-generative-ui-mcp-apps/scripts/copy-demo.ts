import type { Client } from "pg";
import { z } from "zod";
import { setTenant } from "../src/tenant.ts";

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
	[
		"products",
		"product_id, category_id, name, current_price, description, description_embedding, description_model",
	],
	["orders", "order_id, customer_id, order_date, currency"],
	["order_items", "order_id, product_id, quantity, unit_price"],
] as const;

// Gives a company its own copy of the demo company's sales, all or nothing.
// The rows can keep their numbers, because the company is part of every key.
// Row-level security shows one company at a time. So this reads as the demo
// company first, and then writes as the other one.
// The label goes behind each customer's name, so that nobody takes the copy for real sales.
export async function copyDemo(client: Client, orgId: string, label = ""): Promise<void> {
	await client.query("BEGIN");
	try {
		await setTenant(client, DEMO_COMPANY);
		const copies: Array<string> = [];
		for (const [table, columns] of TABLES) {
			const { rows }: { rows: Array<unknown> } = await client.query(
				`SELECT coalesce(json_agg(line), '[]')::text AS lines
				FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) AS line`,
				[DEMO_COMPANY],
			);
			copies.push(z.tuple([z.object({ lines: z.string() })]).parse(rows)[0].lines);
		}
		await setTenant(client, orgId);
		const { rowCount } = await client.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [
			orgId,
		]);
		if (rowCount) {
			throw new Error("This company already has sales data, so nothing was copied.");
		}
		for (const [index, [table, columns]] of TABLES.entries()) {
			await client.query(
				`INSERT INTO ${table} (org_id, ${columns})
				SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)`,
				[orgId, copies[index]],
			);
		}
		// The company had no rows before, so these are only the new ones.
		await client.query("UPDATE customers SET name = name || $2 WHERE org_id = $1", [orgId, label]);
		await client.query(
			"UPDATE staging.flat_sales SET customer_name = customer_name || $2 WHERE org_id = $1",
			[orgId, label],
		);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
