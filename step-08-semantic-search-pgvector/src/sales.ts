import { z } from "zod";
import { currencyOfOrders } from "./settings.ts";
import { rowsSchema } from "./tenant.ts";
import type { Row, TenantDb } from "./tenant.ts";

// Every query in this file is fixed. The model chooses one by its name and gives
// values such as dates, which travel beside the SQL as $1, $2 and so on, and
// never inside it. $1 is always the company from the signed-in user's token.
// Row-level security would hide other companies' rows without it, but two locks
// are better than one, and with the company in it no cache can mix two companies.

// The rows that most queries start from: this company's order lines between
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

// Money becomes a normal number at the very end, after Postgres has added it up exactly.
const TOTALS = `${SOLD}
	SELECT count(DISTINCT order_id)::int AS orders, count(DISTINCT customer_id)::int AS customers,
		coalesce(sum(quantity), 0)::int AS units, coalesce(sum(amount), 0)::float8 AS revenue,
		coalesce(round(sum(amount) / nullif(count(DISTINCT order_id), 0), 2), 0)::float8 AS average_order
	FROM sold`;

// The parts of the total. $4 is the most rows to return.
const PARTS = {
	// The newest months, shown oldest first. The first row is dropped when it is one too many.
	month: `${SOLD}
		SELECT * FROM (
			SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_id)::int AS orders,
				sum(quantity)::int AS units, sum(amount)::float8 AS revenue
			FROM sold GROUP BY 1 ORDER BY 1 DESC LIMIT $4
		) AS newest ORDER BY month`,
	product: `${SOLD}
		SELECT product, category, count(DISTINCT order_id)::int AS orders,
			sum(quantity)::int AS units, sum(amount)::float8 AS revenue
		FROM sold GROUP BY product_id, product, category
		ORDER BY sum(amount) DESC, product LIMIT $4`,
	customer: `${SOLD}
		SELECT customer, city, count(DISTINCT order_id)::int AS orders,
			sum(quantity)::int AS units, sum(amount)::float8 AS revenue
		FROM sold GROUP BY customer_id, customer, city
		ORDER BY sum(amount) DESC, customer LIMIT $4`,
} as const;

// $4 is the most rows to return.
const QUESTIONS = {
	slow_products: {
		meaning: "the products with the fewest units sold, including products with no sales",
		sql: `${SOLD}
			SELECT p.name AS product, coalesce(sum(sold.quantity), 0)::int AS units,
				coalesce(sum(sold.amount), 0)::float8 AS revenue
			FROM products AS p LEFT JOIN sold ON sold.product_id = p.product_id
			WHERE p.org_id = $1 GROUP BY p.product_id, p.name ORDER BY 2, 1 LIMIT $4`,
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
	"slow_products",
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
	currency: z.string(),
	rows: rowsSchema,
	hasMore: z.boolean(),
});

export interface Period {
	from?: string | undefined;
	to?: string | undefined;
}

// Fills in the days that the user left out. It also returns the days that the
// data covers, because "no sales" and "no data" are different answers. Null
// means that the company has no orders at all.
async function findPeriod(db: TenantDb, { from, to }: Period) {
	const [range] = await db.rows(
		"SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
	);
	const { first, last } = dataRangeSchema.parse(range);
	return first === null || last === null
		? null
		: { period: { from: from ?? first, to: to ?? last }, data: { first, last } };
}

export async function answerQuestion(
	db: TenantDb,
	question: z.infer<typeof questionSchema>,
	asked: Period,
	limit: number,
) {
	const found = await findPeriod(db, asked);
	if (!found) {
		return null;
	}
	const { period, data } = found;
	// One row more than asked for tells us whether there are more.
	const rows = await db.rows(QUESTIONS[question].sql, [period.from, period.to, limit + 1]);
	return {
		answer: {
			question,
			...period,
			currency: await currencyOfOrders(db),
			rows: rows.slice(0, limit),
			hasMore: rows.length > limit,
		},
		data,
	};
}

export const partSchema = z.enum(["month", "product", "customer"] satisfies Array<
	keyof typeof PARTS
>);

export const summarySchema = z.object({
	by: partSchema,
	from: z.string(),
	to: z.string(),
	currency: z.string(),
	total: z.object({
		orders: z.number(),
		customers: z.number(),
		units: z.number(),
		revenue: z.number(),
		average_order: z.number(),
	}),
	rows: rowsSchema,
	hasMore: z.boolean(),
});

// The total is of the whole period, also when the rows are only a part of it.
export async function summarize(
	db: TenantDb,
	by: z.infer<typeof partSchema>,
	asked: Period,
	limit: number,
) {
	const found = await findPeriod(db, asked);
	if (!found) {
		return null;
	}
	const { period, data } = found;
	const [total] = await db.rows(TOTALS, [period.from, period.to]);
	const rows = await db.rows(PARTS[by], [period.from, period.to, limit + 1]);
	const hasMore = rows.length > limit;
	return {
		summary: {
			by,
			...period,
			currency: await currencyOfOrders(db),
			total: summarySchema.shape.total.parse(total),
			rows: by === "month" && hasMore ? rows.slice(1) : rows.slice(0, limit),
			hasMore,
		},
		data,
	};
}

const TABLES = {
	customers: "The shops that buy. One row for each customer.",
	categories: "The groups of products, such as Drinks.",
	products: "What the company sells, with today's price in current_price and a short description.",
	orders: "One row for each order: who ordered, on which day, and in which currency.",
	order_items:
		"The products in each order. unit_price is the price on the day of the sale, so it can differ from current_price.",
	company_settings:
		"The company's currency, the start of its financial year and its mark for a large sale. It is empty until an admin changes something.",
	policy_documents: "The company's policy documents, such as its discount policy.",
	policy_passages:
		"The rules in those documents, one row for each line, with the embedding that the search by meaning uses.",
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
export async function describeSchema(db: TenantDb): Promise<z.infer<typeof schemaSchema>> {
	const columns = await db.rows(`
		SELECT table_name AS table, column_name || ' ' ||
			CASE data_type WHEN 'USER-DEFINED' THEN udt_name ELSE data_type END ||
			CASE is_nullable WHEN 'NO' THEN ' NOT NULL' ELSE '' END AS text
		FROM information_schema.columns
		WHERE table_schema = 'public' AND $1::text IS NOT NULL ORDER BY table_name, ordinal_position`);
	// p is a primary key, f a foreign key, u a UNIQUE rule and c a CHECK.
	const rules = await db.rows(`
		SELECT conrelid::regclass::text AS table, pg_get_constraintdef(oid) AS text
		FROM pg_constraint
		WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'f', 'u', 'c')
			AND $1::text IS NOT NULL
		ORDER BY 1, position(contype::text IN 'pfuc'), 2`);
	const [counts] = await db.rows(`
		SELECT
			(SELECT count(*)::int FROM customers WHERE org_id = $1) AS customers,
			(SELECT count(*)::int FROM categories WHERE org_id = $1) AS categories,
			(SELECT count(*)::int FROM products WHERE org_id = $1) AS products,
			(SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
			(SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_items,
			(SELECT count(*)::int FROM company_settings WHERE org_id = $1) AS company_settings,
			(SELECT count(*)::int FROM policy_documents WHERE org_id = $1) AS policy_documents,
			(SELECT count(*)::int FROM policy_passages WHERE org_id = $1) AS policy_passages`);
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
	db: TenantDb,
	question: z.infer<typeof comparisonSchema>,
): Promise<z.infer<typeof comparedSchema>> {
	const { flat, normalized } = COMPARISONS[question];
	return {
		question,
		flat: await db.rows(flat),
		normalized: await db.rows(normalized),
		anomalies: {
			customersWithSeveralCities: await db.rows(`
				SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows,
					min(order_date)::text AS first_order, max(order_date)::text AS last_order
				FROM staging.flat_sales
				WHERE org_id = $1 AND customer_email IN (
					SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
					GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
				GROUP BY 1, 2 ORDER BY 1, 4 LIMIT 20`),
			cellsWithSeveralProducts: await db.rows(`
				SELECT order_id, product, quantity FROM staging.flat_sales
				WHERE org_id = $1 AND product LIKE '%,%' ORDER BY row_no LIMIT 20`),
			customersLostIfOneOrderIsDeleted: await db.rows(`
				SELECT customer_name AS customer, min(order_id) AS only_order FROM staging.flat_sales
				WHERE org_id = $1 GROUP BY 1 HAVING count(DISTINCT order_id) = 1 ORDER BY 1 LIMIT 20`),
		},
	};
}
