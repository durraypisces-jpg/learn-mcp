import { z } from "zod";
import { currencyOfOrders } from "./settings.ts";
import type { Filters, OrdersPage } from "./shapes.ts";
import { filtersSchema, orderSchema } from "./shapes.ts";
import type { TenantDb } from "./tenant.ts";

// The cursor says where the last page stopped, and for which filters. It holds no
// company, and it is no secret: whatever an app puts in it, the queries below
// still see only the signed-in user's company.
const placeSchema = z.object({
	filters: filtersSchema,
	after: z.object({
		date: z.iso.date(),
		total: z.number(),
		id: z.int().positive().max(2_147_483_647),
	}),
});
type Place = z.infer<typeof placeSchema>;

function writeCursor(place: Place): string {
	return Buffer.from(JSON.stringify(place)).toString("base64url");
}

function readCursor(cursor: string): Place | null {
	try {
		return placeSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
	} catch {
		return null;
	}
}

// $1 is always the company, from the token. $2 to $5 are the filters. The names
// match a part of the text, and position() has no special signs as LIKE has.
const MATCHING = `
	FROM orders AS o
	JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
	WHERE o.org_id = $1
		AND ($2::date IS NULL OR o.order_date >= $2::date)
		AND ($3::date IS NULL OR o.order_date <= $3::date)
		AND ($4::text IS NULL OR position(lower($4::text) IN lower(c.name)) > 0)
		AND ($5::text IS NULL OR EXISTS (
			SELECT FROM order_items AS i
			JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
			WHERE i.org_id = $1 AND i.order_id = o.order_id
				AND position(lower($5::text) IN lower(p.name)) > 0))`;

// The page starts after the last order that the caller has seen ($6 and $7), not
// at a row number. So an order that arrives in between can't shift the pages.
const PAGE = `
	SELECT page.order_id, page.date, page.customer,
		count(i.product_id)::int AS products,
		coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
	FROM (
		SELECT o.org_id, o.order_id, o.order_date::text AS date, c.name AS customer
		${MATCHING}
			AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
		ORDER BY o.order_date DESC, o.order_id DESC LIMIT $8
	) AS page
	LEFT JOIN order_items AS i ON i.org_id = $1 AND i.order_id = page.order_id
	GROUP BY page.order_id, page.date, page.customer
	ORDER BY page.date DESC, page.order_id DESC`;

// The same list with the largest total first. The database sorts all matching
// orders before it cuts the page, so the first row is the largest of them all and
// not only of the page. For this it has to add up every matching order.
const LARGEST_PAGE = `
	SELECT found.order_id, found.date, found.customer,
		count(i.product_id)::int AS products,
		coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
	FROM (
		SELECT o.org_id, o.order_id, o.order_date::text AS date, c.name AS customer
		${MATCHING}
	) AS found
	LEFT JOIN order_items AS i ON i.org_id = $1 AND i.order_id = found.order_id
	GROUP BY found.order_id, found.date, found.customer
	HAVING $6::numeric IS NULL
		OR (coalesce(sum(i.quantity * i.unit_price), 0), found.order_id) < ($6::numeric, $7::int)
	ORDER BY coalesce(sum(i.quantity * i.unit_price), 0) DESC, found.order_id DESC
	LIMIT $8`;

function same(a: Filters, b: Filters): boolean {
	return (
		a.from === b.from &&
		a.to === b.to &&
		a.customer === b.customer &&
		a.product === b.product &&
		a.sort === b.sort
	);
}

export type PageProblem = "bad cursor" | "other filters";

export async function listOrders(
	db: TenantDb,
	given: Filters,
	cursor: string | undefined,
	limit: number,
): Promise<OrdersPage | PageProblem> {
	const place = cursor === undefined ? undefined : readCursor(cursor);
	if (place === null) {
		return "bad cursor";
	}
	// The cursor alone is enough. Other filters would silently mix two lists.
	const noneGiven = Object.values(given).every((value) => value === undefined);
	if (place && !noneGiven && !same(given, place.filters)) {
		return "other filters";
	}
	const filters = place ? place.filters : given;
	const largest = filters.sort === "largest";
	const values = [
		filters.from ?? null,
		filters.to ?? null,
		filters.customer ?? null,
		filters.product ?? null,
	];
	const [counted] = await db.rows(`SELECT count(*)::int AS matching ${MATCHING}`, values);
	// One order more than asked for tells us whether there is another page.
	const found = z
		.array(orderSchema)
		.parse(
			await db.rows(largest ? LARGEST_PAGE : PAGE, [
				...values,
				(largest ? place?.after.total : place?.after.date) ?? null,
				place?.after.id ?? null,
				limit + 1,
			]),
		);
	const orders = found.slice(0, limit);
	const last = orders.at(-1);
	return {
		currency: await currencyOfOrders(db),
		matching_orders: Number(counted?.["matching"] ?? 0),
		orders,
		next_cursor:
			last && found.length > limit
				? writeCursor({ filters, after: { date: last.date, total: last.total, id: last.order_id } })
				: null,
		filters,
	};
}
