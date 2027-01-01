import { z } from "zod";
import type { OrderChoices } from "./shapes.ts";
import { orderChoicesSchema } from "./shapes.ts";
import { readSettings } from "./settings.ts";
import type { TenantDb } from "./tenant.ts";

const MOST = 500;

// What the form offers: the customers and products of the user's own company.
// create_order finds a customer by name, and by email when two have the same
// name. So only those customers come with their email, and the others without.
export async function readOrderChoices(db: TenantDb): Promise<OrderChoices> {
	const customers = await db.rows(
		`SELECT c.name || ', ' || c.city AS label,
			CASE WHEN count(*) OVER (PARTITION BY lower(c.name)) > 1 THEN c.email ELSE c.name END AS value
		FROM customers AS c WHERE c.org_id = $1 ORDER BY c.name, c.city, c.customer_id LIMIT $2`,
		[MOST + 1],
	);
	const products = await db.rows(
		`SELECT name, current_price::float8 AS price FROM products
		WHERE org_id = $1 ORDER BY name LIMIT $2`,
		[MOST + 1],
	);
	const { currency } = await readSettings(db);
	return orderChoicesSchema.parse({
		currency,
		customers: customers.slice(0, MOST),
		products: products.slice(0, MOST),
		incomplete: customers.length > MOST || products.length > MOST,
	});
}

export const openFormSchema = z.object({
	customer: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.optional()
		.describe("The customer's name, if the user gave one. The form then starts with it."),
	lines: z
		.array(
			z.object({
				product: z.string().trim().min(1).max(100).describe("The product's name"),
				quantity: z
					.int()
					.min(1)
					.max(10_000)
					.optional()
					.describe("How many units. Leave it out if the user didn't say it, and never guess 1."),
			}),
		)
		.max(50)
		.default([])
		.describe("The products that the user already named. Leave it out if there are none."),
});
