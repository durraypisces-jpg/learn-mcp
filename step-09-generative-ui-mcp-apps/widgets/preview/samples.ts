import { z } from "zod";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { OrdersPage, Part, Summary } from "../../src/shapes.ts";
import { filtersSchema, partSchema } from "../../src/shapes.ts";
import orderForm from "../../dist/widgets/order-form.html?raw";
import ordersTable from "../../dist/widgets/orders-table.html?raw";
import salesChart from "../../dist/widgets/sales-chart.html?raw";

export type Result = Awaited<ReturnType<App["callServerTool"]>>;
export type Sample = {
	page: string;
	// Without a result, the page waits.
	result?: Result;
	// What the made-up server answers when the page calls a tool.
	calls?: (tool: string, args: object) => Result;
};

function ok(structuredContent: object): Result {
	return {
		content: [{ type: "text", text: "The text answer" }],
		structuredContent: { ...structuredContent },
	};
}

function failed(text: string): Result {
	return { content: [{ type: "text", text }], isError: true };
}

// Made-up orders. One customer's name tries to run a script.
const SHOPS = [
	"City Mart (test)",
	"Green Corner Shop (test)",
	"<img src=x onerror=alert(1)>",
	"The Very Long Name of a Family Supermarket and Bakery (test)",
];

function ordersPage(first: number, count: number, more: boolean): OrdersPage {
	return {
		currency: "PKR",
		matching_orders: 242,
		orders: Array.from({ length: count }, (_, at) => ({
			order_id: first - at,
			date: `2026-11-${String(30 - (at % 28)).padStart(2, "0")}`,
			customer: SHOPS[at % SHOPS.length] ?? "",
			products: 1 + (at % 5),
			total: 1250.5 + ((at * 7919) % 90_000),
		})),
		next_cursor: more ? "next" : null,
		filters: {},
	};
}

function sales(by: Part, rows = 12): Summary {
	const names = {
		month: (at: number) =>
			new Date(Date.UTC(2026, 11 - (rows - 1 - at), 1)).toISOString().slice(0, 7),
		product: (at: number) =>
			["Basmati Rice", "Green Tea", "Chilli Powder, Extra Hot"][at] ?? `Product ${at}`,
		customer: (at: number) => SHOPS[at] ?? `Shop ${at} (test)`,
	};
	return {
		by,
		from: "2026-01-01",
		to: "2026-12-31",
		currency: "PKR",
		total: { orders: 242, customers: 18, units: 5310, revenue: 2_284_310.5, average_order: 9439.3 },
		rows: Array.from({ length: rows }, (_, at) => ({
			[by]: names[by](at),
			orders: 20 - at,
			units: 400 - at * 9,
			revenue: by === "month" ? 90_000 + ((at * 7919) % 110_000) : Math.round(400_000 / (at + 1)),
		})),
		hasMore: by !== "month",
	};
}

// A made-up form, and a server that answers like ours. It keeps no orders.
const FORM = { request_id: "3f0a1c5e-7d2b-4c38-9a51-6e0f4b7d2a10", customer: null, lines: [] };
const CHOICES = {
	currency: "PKR",
	customers: [
		{ label: "City Mart (test), Karachi", value: "City Mart (test)" },
		{ label: "Green Corner Shop (test), Lahore", value: "lahore@shop.example" },
		{ label: "Green Corner Shop (test), Multan", value: "multan@shop.example" },
		{ label: "<img src=x onerror=alert(1)>, Quetta", value: "<img src=x onerror=alert(1)>" },
	],
	products: [
		{ name: "Basmati Rice", price: 1850 },
		{ name: "Chilli Powder, Extra Hot", price: 320.5 },
		{ name: "Green Tea", price: 450 },
	],
	incomplete: false,
};
const orderSchema = z.object({
	customer: z.string(),
	lines: z.array(z.object({ product: z.string(), quantity: z.number() })),
});

function formServer(tool: string, args: object): Result {
	if (tool === "list_order_choices") {
		return ok(CHOICES);
	}
	const { customer, lines } = orderSchema.parse(args);
	const priced = lines.map((line) => {
		const price = CHOICES.products.find(({ name }) => name === line.product)?.price ?? 0;
		return { ...line, unit_price: price, amount: price * line.quantity };
	});
	return ok({
		order_id: 243,
		date: "2026-12-31",
		customer,
		currency: "PKR",
		lines: priced,
		total: priced.reduce((sum, { amount }) => sum + amount, 0),
		already_saved: false,
	});
}

export const SAMPLES: Record<string, Sample> = {
	"Orders: full": {
		page: ordersTable,
		result: ok(ordersPage(242, 20, true)),
		calls: (_tool, args) => {
			const filters = filtersSchema.parse(args);
			if (filters.sort !== "largest") {
				return ok(ordersPage(filters.sort ? 242 : 222, 20, Boolean(filters.sort)));
			}
			const page = ordersPage(242, 20, false);
			return ok({ ...page, filters, orders: page.orders.toSorted((a, b) => b.total - a.total) });
		},
	},
	"Orders: next page fails": {
		page: ordersTable,
		result: ok(ordersPage(242, 20, true)),
		calls: () => failed("The sales database didn't answer. Try once more."),
	},
	"Orders: empty": {
		page: ordersTable,
		result: ok({
			currency: "PKR",
			matching_orders: 0,
			orders: [],
			next_cursor: null,
			filters: { customer: "Nobody" },
		}),
	},
	"Orders: error": {
		page: ordersTable,
		result: failed("The sales database didn't answer. Try once more."),
	},
	"Orders: waiting": { page: ordersTable },
	"Form: empty": { page: orderForm, result: ok(FORM), calls: formServer },
	"Form: started in the chat": {
		page: orderForm,
		result: ok({
			...FORM,
			customer: "city mart (test)",
			lines: [
				{ product: "Green Tea", quantity: 12 },
				{ product: "Basmati Rice", quantity: null },
				{ product: "Brown Rice", quantity: 3 },
			],
		}),
		calls: formServer,
	},
	"Form: saving fails": {
		page: orderForm,
		result: ok({
			...FORM,
			customer: "City Mart (test)",
			lines: [{ product: "Green Tea", quantity: 12 }],
		}),
		calls: (tool, args) =>
			tool === "create_order" ? failed("The database didn't answer.") : formServer(tool, args),
	},
	"Form: no lists": {
		page: orderForm,
		result: ok(FORM),
		calls: () => failed("The sales database didn't answer."),
	},
	"Sales: months": {
		page: salesChart,
		result: ok(sales("month")),
		calls: (_tool, args) => ok(sales(z.object({ by: partSchema }).parse(args).by)),
	},
	"Sales: 36 months": { page: salesChart, result: ok(sales("month", 36)) },
	"Sales: products": { page: salesChart, result: ok(sales("product")) },
	"Sales: one month": { page: salesChart, result: ok(sales("month", 1)) },
	"Sales: nothing sold": { page: salesChart, result: ok(sales("month", 0)) },
	"Sales: error": { page: salesChart, result: failed("The sales database didn't answer.") },
};
