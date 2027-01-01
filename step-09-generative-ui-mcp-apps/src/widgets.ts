import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Made by npm run build:widgets, which runs by itself before dev, test and deploy.
import orderForm from "../dist/widgets/order-form.html?raw";
import ordersTable from "../dist/widgets/orders-table.html?raw";
import salesChart from "../dist/widgets/sales-chart.html?raw";

// The address of each page. Apps keep a copy of a page under its address, so
// raise the version when a page changes, or people keep seeing the old one.
// An app also remembers our list of tools, and so the old address, until somebody
// refreshes it. That is why the server answers every older address too.
export const ORDERS_TABLE = "ui://stockroom/v2/orders-table.html";
export const ORDER_FORM = "ui://stockroom/v3/order-form.html";
export const SALES_CHART = "ui://stockroom/v2/sales-chart.html";

const PAGES = [
	{
		uri: ORDERS_TABLE,
		name: "Orders table",
		description:
			"A table of single orders from list_orders, to look through, sort and check one by one.",
		html: ordersTable,
	},
	{
		uri: SALES_CHART,
		name: "Sales chart",
		description:
			"A bar chart of the totals from get_sales_summary, to see a trend or compare products or customers.",
		html: salesChart,
	},
	{
		uri: ORDER_FORM,
		name: "Order form",
		description:
			"A form from open_order_form for entering a new order. Nothing is saved until the user presses Save order.",
		html: orderForm,
	},
];

// The label that links a tool to its page. Apps without screens ignore it, and
// show the tool's text.
export function shownBy(resourceUri: string) {
	return { ui: { resourceUri } };
}

// Keeps a tool out of the model's list. It is no protection: whoever has a token can
// still call the tool.
export const FOR_PAGES_ONLY = { ui: { visibility: ["app"] } };

// For v3, these are v1 and v2. They give the newest page, so a page must go on
// understanding what the tools return.
export function olderAddresses(uri: string): Array<string> {
	const newest = Number(/\/v(\d+)\//.exec(uri)?.[1] ?? 1);
	return Array.from({ length: newest - 1 }, (_, at) => uri.replace(`/v${newest}/`, `/v${at + 1}/`));
}

// The pages are the same for every company and hold no data. The data comes only
// with a tool's result, for the signed-in user's company.
export function registerWidgets(server: McpServer): void {
	for (const { uri: newest, name, description, html } of PAGES) {
		for (const uri of [newest, ...olderAddresses(newest)]) {
			const title = uri === newest ? name : `${name}, for apps that remember ${uri}`;
			registerAppResource(server, title, uri, { description }, () => ({
				contents: [
					{
						uri,
						mimeType: RESOURCE_MIME_TYPE,
						text: html,
						// No addresses are listed, so the page may load and call nothing outside.
						_meta: { ui: { csp: {}, prefersBorder: true } },
					},
				],
			}));
		}
	}
}
