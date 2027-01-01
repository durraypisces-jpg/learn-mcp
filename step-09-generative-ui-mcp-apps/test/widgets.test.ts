import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";

const APP_PAGE = "text/html;profile=mcp-app";
// The tools that have a screen, and the page of each.
const SCREENS = {
	get_sales_summary: "ui://stockroom/v2/sales-chart.html",
	open_order_form: "ui://stockroom/v3/order-form.html",
	list_orders: "ui://stockroom/v2/orders-table.html",
};

let token: string;

async function send<T>(result: z.ZodType<T>, method: string, params: object = {}): Promise<T> {
	const response = await exports.default.fetch(mcpRequest(token, method, params));
	const body = await response.text();
	const data = body.split("\n").find((line) => line.startsWith("data: "));
	const message: unknown = JSON.parse(data?.slice(6) ?? body);
	return z.object({ result }).parse(message).result;
}

async function readPage(uri: string) {
	return send(
		z.object({ contents: z.array(z.object({ uri: z.string(), text: z.string() })) }),
		"resources/read",
		{ uri },
	);
}

beforeAll(async () => {
	token = (await connectNewPerson("widgets@example.com")).access;
});

describe("the screens in the chat", () => {
	it("links exactly the planned tools to a page", async () => {
		const { tools } = await send(
			z.object({
				tools: z.array(
					z.object({
						name: z.string(),
						_meta: z
							.object({
								ui: z
									.object({
										resourceUri: z.string().optional(),
										visibility: z.array(z.string()).optional(),
									})
									.optional(),
							})
							.optional(),
					}),
				),
			}),
			"tools/list",
		);
		const linked = tools.flatMap(({ name, _meta }) =>
			_meta?.ui?.resourceUri ? [[name, _meta.ui.resourceUri]] : [],
		);
		expect(Object.fromEntries(linked)).toEqual(SCREENS);
		const hidden = tools.filter(({ _meta }) => _meta?.ui?.visibility?.join() === "app");
		expect(hidden.map(({ name }) => name)).toEqual(["list_order_choices"]);
	});

	it.each(Object.values(SCREENS))("serves %s as one file that loads nothing", async (uri) => {
		const { contents } = await send(
			z.object({
				contents: z.array(
					z.object({ mimeType: z.string(), text: z.string(), _meta: z.looseObject({}) }),
				),
			}),
			"resources/read",
			{ uri },
		);
		expect(contents).toHaveLength(1);
		expect(contents[0]?.mimeType).toBe(APP_PAGE);
		expect(contents[0]?._meta["ui"]).toMatchObject({ csp: {} });
		const html = contents[0]?.text ?? "";
		expect(html).toContain('<div id="root">');
		// Scripts and styles are inside. A file beside the page would never load.
		expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
	});

	// ChatGPT once asked for v1 after an update that served only v2, and no screen opened.
	it.each([
		["ui://stockroom/v1/sales-chart.html", SCREENS.get_sales_summary],
		["ui://stockroom/v1/orders-table.html", SCREENS.list_orders],
		["ui://stockroom/v1/order-form.html", SCREENS.open_order_form],
		["ui://stockroom/v2/order-form.html", SCREENS.open_order_form],
	])("gives an app that remembers %s the newest page", async (old, newest) => {
		const [before, now] = await Promise.all([readPage(old), readPage(newest)]);
		expect(before.contents[0]?.uri).toBe(old);
		expect(before.contents[0]?.text).toBe(now.contents[0]?.text);
	});

	it("serves no page without a signed-in user", async () => {
		const response = await exports.default.fetch(
			mcpRequest(null, "resources/read", { uri: SCREENS.list_orders }),
		);
		expect(response.status).toBe(401);
	});
});
