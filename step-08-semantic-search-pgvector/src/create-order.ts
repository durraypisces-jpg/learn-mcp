import { z } from "zod";
import { lockCompany, readSettings } from "./settings.ts";
import type { TenantDb } from "./tenant.ts";

export const newOrderSchema = z.object({
	customer: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The customer's full name as the user gave it, or the customer's email"),
	lines: z
		.array(
			z.object({
				product: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe("The product's full name, such as Green Tea"),
				quantity: z.int().min(1).max(10_000).describe("How many units"),
			}),
		)
		.min(1)
		.max(50)
		.describe("The products of this order, each one only once"),
	request_id: z
		.uuid()
		.describe(
			"A new random UUID for every new order. Only when you try the same order again after an error, use the same one again: then the order can't be saved twice.",
		),
});
export type NewOrder = z.infer<typeof newOrderSchema>;

const lineSchema = z.object({
	product: z.string(),
	quantity: z.number(),
	unit_price: z.number(),
	amount: z.number(),
});

export const savedOrderSchema = z.object({
	order_id: z.number(),
	date: z.string(),
	customer: z.string(),
	currency: z.string(),
	lines: z.array(lineSchema),
	total: z.number(),
	already_saved: z.boolean(),
});
type SavedOrder = z.infer<typeof savedOrderSchema>;

// Something that the user has to clear up. Nothing was saved, and the text says
// what to do. It only ever names things of the user's own company.
export interface Problem {
	problem: string;
}

// Names of this company that share a word with the wanted one.
const SIMILAR = `
	EXISTS (
		SELECT FROM unnest(string_to_array(lower($2::text), ' ')) AS word
		WHERE length(word) >= 3 AND position(word IN lower(name)) > 0)`;

function suggest(rows: Array<{ [column: string]: string | number | null }>): string {
	const names = rows.map((row) => row["name"]);
	return names.length > 0 ? ` Similar names: ${names.join(", ")}.` : "";
}

async function findCustomer(db: TenantDb, wanted: string): Promise<number | Problem> {
	const found = await db.rows(
		`SELECT customer_id AS id, name, email, city FROM customers
		WHERE org_id = $1 AND lower($2::text) IN (lower(name), lower(email))
		ORDER BY customer_id LIMIT 10`,
		[wanted],
	);
	const [only] = found;
	if (only && found.length === 1) {
		return Number(only["id"]);
	}
	if (only) {
		const list = found.map((row) => `${row["name"]} in ${row["city"]} (${row["email"]})`);
		return {
			problem: `Several customers have the name "${wanted}": ${list.join("; ")}. Ask the user which one, and give that customer's email.`,
		};
	}
	const similar = await db.rows(
		`SELECT name FROM customers WHERE org_id = $1 AND ${SIMILAR} ORDER BY name LIMIT 5`,
		[wanted],
	);
	return {
		problem: `There is no customer "${wanted}".${suggest(similar)} Ask the user which customer they mean. This tool can't add a new customer.`,
	};
}

type Line = { product_id: number; quantity: number };

async function findProducts(
	db: TenantDb,
	wanted: NewOrder["lines"],
): Promise<Array<Line> | Problem> {
	const names = JSON.stringify(wanted.map((line) => line.product.toLowerCase()));
	const found = await db.rows(
		`SELECT product_id AS id, name FROM products
		WHERE org_id = $1 AND lower(name) IN (SELECT json_array_elements_text($2::json))`,
		[names],
	);
	const lines: Array<Line> = [];
	for (const { product, quantity } of wanted) {
		// Two products can differ only in their capital letters. Then the exact name decides.
		const matches = found.filter(
			(row) => String(row["name"]).toLowerCase() === product.toLowerCase(),
		);
		const match = matches.length > 1 ? matches.find((row) => row["name"] === product) : matches[0];
		if (!match) {
			if (matches.length > 1) {
				return {
					problem: `Several products are called "${product}".${suggest(matches)} Give the exact name, with the same capital letters.`,
				};
			}
			const similar = await db.rows(
				`SELECT name FROM products WHERE org_id = $1 AND ${SIMILAR} ORDER BY name LIMIT 5`,
				[product],
			);
			return {
				problem: `There is no product "${product}".${suggest(similar)} Ask the user which product they mean. Don't choose one yourself.`,
			};
		}
		const id = Number(match["id"]);
		if (lines.some((line) => line.product_id === id)) {
			return {
				problem: `The product "${product}" is in this order more than once. Ask the user whether to add the quantities together, and then give it once.`,
			};
		}
		lines.push({ product_id: id, quantity });
	}
	return lines;
}

async function readOrder(db: TenantDb, id: number): Promise<Omit<SavedOrder, "already_saved">> {
	const [order] = await db.rows(
		`SELECT o.order_id, o.order_date::text AS date, o.currency, c.name AS customer
		FROM orders AS o JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		WHERE o.org_id = $1 AND o.order_id = $2`,
		[id],
	);
	const lines = await db.rows(
		`SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price,
			(i.quantity * i.unit_price)::float8 AS amount
		FROM order_items AS i
		JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
		WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY p.name`,
		[id],
	);
	const [sum] = await db.rows(
		`SELECT sum(quantity * unit_price)::float8 AS total FROM order_items
		WHERE org_id = $1 AND order_id = $2`,
		[id],
	);
	return savedOrderSchema
		.omit({ already_saved: true })
		.parse({ ...order, lines, total: sum?.["total"] });
}

// Runs in one transaction. Whatever fails in here, nothing of the order stays.
export async function createOrder(db: TenantDb, order: NewOrder): Promise<SavedOrder | Problem> {
	// One order at a time for each company. Without this, two calls at the same
	// moment could take the same number, or save the same request twice.
	await lockCompany(db);

	const customer = await findCustomer(db, order.customer);
	if (typeof customer !== "number") {
		return customer;
	}
	const lines = await findProducts(db, order.lines);
	if (!Array.isArray(lines)) {
		return lines;
	}

	const [earlier] = await db.rows(
		"SELECT order_id, customer_id FROM orders WHERE org_id = $1 AND request_id = $2::uuid",
		[order.request_id],
	);
	if (earlier) {
		const id = Number(earlier["order_id"]);
		const saved = await db.rows(
			"SELECT product_id, quantity FROM order_items WHERE org_id = $1 AND order_id = $2",
			[id],
		);
		const same =
			earlier["customer_id"] === customer &&
			saved.length === lines.length &&
			lines.every((line) =>
				saved.some(
					(row) => row["product_id"] === line.product_id && row["quantity"] === line.quantity,
				),
			);
		return same
			? { ...(await readOrder(db, id)), already_saved: true }
			: {
					problem: `This request_id belongs to order ${id}, which is a different order. Nothing was saved now. For a new order, call again with a new random UUID.`,
				};
	}

	// The next number of this company. A counter for all companies together would
	// have gaps, and the gaps would tell one company how many orders others have.
	// The day is the one in Pakistan, where these companies work, and not in London.
	// The currency comes from the database and not from the cache, and it stays on the order.
	const { currency } = await readSettings(db);
	const [added] = await db.rows(
		`INSERT INTO orders (org_id, order_id, customer_id, order_date, request_id, currency)
		SELECT $1::text, coalesce(max(order_id), 0) + 1, $2::int, (now() AT TIME ZONE 'Asia/Karachi')::date, $3::uuid, $4
		FROM orders WHERE org_id = $1
		RETURNING order_id`,
		[customer, order.request_id, currency],
	);
	const id = Number(added?.["order_id"]);
	// The price is copied from the product here, in the database. No caller can give one.
	const copied = await db.rows(
		`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
		SELECT p.org_id, $2::int, p.product_id, line.quantity, p.current_price
		FROM json_to_recordset($3::json) AS line (product_id int, quantity int)
		JOIN products AS p ON p.org_id = $1 AND p.product_id = line.product_id
		RETURNING product_id`,
		[id, JSON.stringify(lines)],
	);
	if (copied.length !== lines.length) {
		throw new Error("A product disappeared while its order was being saved");
	}
	return { ...(await readOrder(db, id)), already_saved: false };
}
