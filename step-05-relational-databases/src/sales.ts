import type { Client } from "pg";
import { z } from "zod";
import { withDatabase } from "./db.ts";

// Every query in this file is fixed. The model chooses one by its name and gives
// values such as dates, which travel beside the SQL as $1, $2 and so on, and
// never inside it. $1 is always the company from the signed-in user's token.

// One line of an answer, such as { customer: "City Mart", revenue: 512000 }.
const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
type Row = z.infer<typeof rowSchema>;
const rowsSchema = z.array(rowSchema);

export interface SalesReader {
	rows: (sql: string, values?: Array<string | number>) => Promise<Array<Row>>;
}

// Lends a reader that sees one company. READ ONLY makes the database itself
// refuse any change, even if one of our queries had a mistake.
export async function readSales<T>(
	connectionString: string,
	orgId: string,
	work: (reader: SalesReader) => Promise<T>,
): Promise<T> {
	return withDatabase(connectionString, async (client: Client) => {
		await client.query("BEGIN READ ONLY");
		await client.query("SET LOCAL statement_timeout = '10s'");
		const result = await work({
			rows: async (sql, values = []) =>
				rowsSchema.parse((await client.query(sql, [orgId, ...values])).rows),
		});
		await client.query("COMMIT");
		return result;
	});
}

// The rows that most questions start from: this company's order lines between
// the first day ($2) and the last day ($3), with their customer and product.
const SOLD = `
	WITH sold AS (
		SELECT o.order_id, o.order_date, c.customer_id, c.name AS customer, c.city,
			p.product_id, p.name AS product, g.name AS category,
			i.quantity, i.unit_price, i.quantity * i.unit_price AS amount
		FROM orders AS o
		JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
		JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		JOIN products AS p ON p.org_id = o.org_id AND p.product_id = i.product_id
		JOIN categories AS g ON g.org_id = p.org_id AND g.category_id = p.category_id
		WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
	)`;

// $4 is the most rows to return. Money becomes a normal number at the very end,
// after Postgres has added it up exactly.
const QUESTIONS = {
	sales_summary: {
		meaning: "total revenue, orders, customers, units sold and average order value",
		sql: `${SOLD}
			SELECT count(DISTINCT order_id)::int AS orders, count(DISTINCT customer_id)::int AS customers,
				sum(quantity)::int AS units, sum(amount)::float8 AS revenue,
				round(sum(amount) / count(DISTINCT order_id), 2)::float8 AS average_order
			FROM sold HAVING count(*) > 0 LIMIT $4`,
	},
	monthly_revenue: {
		meaning: "revenue and number of orders in each month, oldest first",
		sql: `${SOLD}
			SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_id)::int AS orders,
				sum(amount)::float8 AS revenue
			FROM sold GROUP BY 1 ORDER BY 1 LIMIT $4`,
	},
	top_products: {
		meaning: "the products with the most revenue, with the units sold",
		sql: `${SOLD}
			SELECT product, category, sum(quantity)::int AS units, sum(amount)::float8 AS revenue
			FROM sold GROUP BY product_id, product, category
			ORDER BY sum(amount) DESC, product LIMIT $4`,
	},
	slow_products: {
		meaning: "the products with the fewest units sold, including products with no sales",
		sql: `${SOLD}
			SELECT p.name AS product, coalesce(sum(sold.quantity), 0)::int AS units,
				coalesce(sum(sold.amount), 0)::float8 AS revenue
			FROM products AS p LEFT JOIN sold ON sold.product_id = p.product_id
			WHERE p.org_id = $1 GROUP BY p.product_id, p.name ORDER BY 2, 1 LIMIT $4`,
	},
	top_customers: {
		meaning: "the customers who bought the most, by revenue",
		sql: `${SOLD}
			SELECT customer, city, count(DISTINCT order_id)::int AS orders, sum(amount)::float8 AS revenue
			FROM sold GROUP BY customer_id, customer, city
			ORDER BY sum(amount) DESC, customer LIMIT $4`,
	},
	inactive_customers: {
		meaning: "the customers with no order in the period, with the date of their last order ever",
		sql: `
			SELECT c.name AS customer, c.city, max(o.order_date)::text AS last_order
			FROM customers AS c
			LEFT JOIN orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
			WHERE c.org_id = $1
			GROUP BY c.org_id, c.customer_id
			HAVING count(*) FILTER (WHERE o.order_date BETWEEN $2::date AND $3::date) = 0
			ORDER BY max(o.order_date) DESC NULLS LAST, c.name LIMIT $4`,
	},
	revenue_by_category: {
		meaning: "revenue and units sold in each product category",
		sql: `${SOLD}
			SELECT category, sum(quantity)::int AS units, sum(amount)::float8 AS revenue
			FROM sold GROUP BY category ORDER BY sum(amount) DESC, category LIMIT $4`,
	},
	revenue_by_city: {
		meaning: "revenue by the city where each customer is today",
		sql: `${SOLD}
			SELECT city, count(DISTINCT customer_id)::int AS customers, sum(amount)::float8 AS revenue
			FROM sold GROUP BY city ORDER BY sum(amount) DESC, city LIMIT $4`,
	},
	largest_orders: {
		meaning: "the single orders with the highest totals",
		sql: `${SOLD}
			SELECT order_id, order_date::text AS date, customer, sum(amount)::float8 AS total
			FROM sold GROUP BY order_id, order_date, customer
			ORDER BY sum(amount) DESC, order_id LIMIT $4`,
	},
	price_changes: {
		meaning: "the products sold at more than one price, with the lowest, highest and current price",
		sql: `${SOLD}
			SELECT product, min(unit_price)::float8 AS lowest_paid, max(unit_price)::float8 AS highest_paid,
				p.current_price::float8 AS current_price
			FROM sold JOIN products AS p ON p.org_id = $1 AND p.product_id = sold.product_id
			GROUP BY sold.product_id, product, p.current_price
			HAVING min(unit_price) <> max(unit_price) ORDER BY product LIMIT $4`,
	},
} as const;

export const questionSchema = z.enum([
	"sales_summary",
	"monthly_revenue",
	"top_products",
	"slow_products",
	"top_customers",
	"inactive_customers",
	"revenue_by_category",
	"revenue_by_city",
	"largest_orders",
	"price_changes",
] satisfies Array<keyof typeof QUESTIONS>);

// The list that the model reads to choose a question.
export const QUESTION_LIST = questionSchema.options
	.map((name) => `${name}: ${QUESTIONS[name].meaning}`)
	.join("; ");

const dataRangeSchema = z.object({ first: z.string().nullable(), last: z.string().nullable() });

export const answerSchema = z.object({
	question: questionSchema,
	from: z.string(),
	to: z.string(),
	currency: z.literal("PKR"),
	rows: rowsSchema,
	hasMore: z.boolean(),
});

export interface Period {
	from?: string | undefined;
	to?: string | undefined;
}

// Returns null when the company has no orders at all. Otherwise it also says
// which days the data covers, because "no sales" and "no data" are different answers.
export async function answerQuestion(
	reader: SalesReader,
	question: z.infer<typeof questionSchema>,
	{ from, to }: Period,
	limit: number,
) {
	const [range] = await reader.rows(
		"SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
	);
	const { first, last } = dataRangeSchema.parse(range);
	if (first === null || last === null) {
		return null;
	}
	const period = { from: from ?? first, to: to ?? last };
	// One row more than asked for tells us whether there are more.
	const rows = await reader.rows(QUESTIONS[question].sql, [period.from, period.to, limit + 1]);
	return {
		answer: {
			question,
			...period,
			currency: "PKR" as const,
			rows: rows.slice(0, limit),
			hasMore: rows.length > limit,
		},
		data: { first, last },
	};
}

const TABLES = {
	customers: "The shops that buy. One row for each customer.",
	categories: "The groups of products, such as Drinks.",
	products: "What the company sells, with today's price in current_price.",
	orders: "One row for each order: who ordered, and on which day.",
	order_items:
		"The products in each order. unit_price is the price on the day of the sale, so it can differ from current_price.",
};

export const schemaSchema = z.object({
	tables: z.array(
		z.object({
			table: z.string(),
			purpose: z.string(),
			rows: z.number(),
			columns: z.array(z.string()),
			rules: z.array(z.string()),
		}),
	),
});

function textsOf(rows: Array<Row>, table: string): Array<string> {
	return rows.flatMap((row) => (row["table"] === table ? [String(row["text"])] : []));
}

// Reads the design from Postgres itself, so the answer can't be out of date.
export async function describeSchema(reader: SalesReader): Promise<z.infer<typeof schemaSchema>> {
	const columns = await reader.rows(`
		SELECT table_name AS table, column_name || ' ' || data_type ||
			CASE is_nullable WHEN 'NO' THEN ' NOT NULL' ELSE '' END AS text
		FROM information_schema.columns
		WHERE table_schema = 'public' AND $1::text IS NOT NULL ORDER BY table_name, ordinal_position`);
	// p is a primary key, f a foreign key, u a UNIQUE rule and c a CHECK.
	const rules = await reader.rows(`
		SELECT conrelid::regclass::text AS table, pg_get_constraintdef(oid) AS text
		FROM pg_constraint
		WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'f', 'u', 'c')
			AND $1::text IS NOT NULL
		ORDER BY 1, position(contype::text IN 'pfuc'), 2`);
	const [counts] = await reader.rows(`
		SELECT
			(SELECT count(*)::int FROM customers WHERE org_id = $1) AS customers,
			(SELECT count(*)::int FROM categories WHERE org_id = $1) AS categories,
			(SELECT count(*)::int FROM products WHERE org_id = $1) AS products,
			(SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
			(SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_items`);
	return {
		tables: Object.entries(TABLES).map(([table, purpose]) => ({
			table,
			purpose,
			rows: Number(counts?.[table] ?? 0),
			columns: textsOf(columns, table),
			rules: textsOf(rules, table),
		})),
	};
}

// The same question, asked the obvious way in each design.
const COMPARISONS = {
	customers_by_city: {
		flat: `SELECT customer_city AS city, count(DISTINCT customer_email)::int AS customers
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
		normalized: `SELECT city, count(*)::int AS customers
			FROM customers WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
	order_lines_by_product: {
		flat: `SELECT product, count(*)::int AS order_lines
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
		normalized: `SELECT p.name AS product, count(i.order_id)::int AS order_lines
			FROM products AS p
			LEFT JOIN order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
			WHERE p.org_id = $1 GROUP BY p.product_id, p.name ORDER BY 1`,
	},
} as const;

export const comparisonSchema = z.enum([
	"customers_by_city",
	"order_lines_by_product",
] satisfies Array<keyof typeof COMPARISONS>);

export const comparedSchema = z.object({
	question: comparisonSchema,
	flat: rowsSchema,
	normalized: rowsSchema,
	anomalies: z.object({
		customersWithSeveralCities: rowsSchema,
		cellsWithSeveralProducts: rowsSchema,
		customersLostIfOneOrderIsDeleted: rowsSchema,
	}),
});

export async function compareDesigns(
	reader: SalesReader,
	question: z.infer<typeof comparisonSchema>,
): Promise<z.infer<typeof comparedSchema>> {
	const { flat, normalized } = COMPARISONS[question];
	return {
		question,
		flat: await reader.rows(flat),
		normalized: await reader.rows(normalized),
		anomalies: {
			customersWithSeveralCities: await reader.rows(`
				SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows,
					min(order_date)::text AS first_order, max(order_date)::text AS last_order
				FROM staging.flat_sales
				WHERE org_id = $1 AND customer_email IN (
					SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
					GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
				GROUP BY 1, 2 ORDER BY 1, 4 LIMIT 20`),
			cellsWithSeveralProducts: await reader.rows(`
				SELECT order_id, product, quantity FROM staging.flat_sales
				WHERE org_id = $1 AND product LIKE '%,%' ORDER BY row_no LIMIT 20`),
			customersLostIfOneOrderIsDeleted: await reader.rows(`
				SELECT customer_name AS customer, min(order_id) AS only_order FROM staging.flat_sales
				WHERE org_id = $1 GROUP BY 1 HAVING count(DISTINCT order_id) = 1 ORDER BY 1 LIMIT 20`),
		},
	};
}
