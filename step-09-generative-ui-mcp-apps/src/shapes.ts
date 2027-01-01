import { z } from "zod";

// The shapes of the answers that a screen shows. The server promises them, and
// the pages in widgets/ check them, so both sides always use the same schema.
// This file must stay free of server code, because it also runs in the browser.
// Which orders to show, and in which order. A missing filter means "all of them",
// and a missing sort means "newest first".
export const filtersSchema = z.object({
	from: z.iso.date().optional(),
	to: z.iso.date().optional(),
	customer: z.string().optional(),
	product: z.string().optional(),
	sort: z.enum(["newest", "largest"]).optional(),
});
export type Filters = z.infer<typeof filtersSchema>;

export const orderSchema = z.object({
	order_id: z.number(),
	date: z.string(),
	customer: z.string(),
	products: z.number(),
	total: z.number(),
});

export const ordersPageSchema = z.object({
	currency: z.string(),
	matching_orders: z.number(),
	orders: z.array(orderSchema),
	next_cursor: z.string().nullable(),
	// The table needs them to ask for the same orders in another order.
	filters: filtersSchema,
});
export type OrdersPage = z.infer<typeof ordersPageSchema>;

// One line of an answer, such as { customer: "City Mart", revenue: 512000 }.
export const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type Row = z.infer<typeof rowSchema>;
export const rowsSchema = z.array(rowSchema);

// How to split a total.
export const partSchema = z.enum(["month", "product", "customer"]);
export type Part = z.infer<typeof partSchema>;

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
export type Summary = z.infer<typeof summarySchema>;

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
export type SavedOrder = z.infer<typeof savedOrderSchema>;

// What open_order_form gives to the form. The server makes the request_id, so a form
// that is sent twice, or opened again in an old chat, can't save a second order.
export const orderFormSchema = z.object({
	request_id: z.uuid(),
	customer: z.string().nullable(),
	lines: z.array(z.object({ product: z.string(), quantity: z.number().nullable() })),
});
export type OrderForm = z.infer<typeof orderFormSchema>;

export const orderChoicesSchema = z.object({
	currency: z.string(),
	customers: z.array(z.object({ label: z.string(), value: z.string() })),
	products: z.array(z.object({ name: z.string(), price: z.number() })),
	// True when there are more than the form can offer.
	incomplete: z.boolean(),
});
export type OrderChoices = z.infer<typeof orderChoicesSchema>;
