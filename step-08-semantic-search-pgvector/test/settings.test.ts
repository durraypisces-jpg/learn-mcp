import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { tenantKey } from "../src/tenant-context.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Sara's shop has sales. Bilal's and Noor's companies are still empty. Omar is
// a member of Sara's shop, and the admin of his own company.
let sara: Person;
let bilal: Person;
let noor: Person;
let omar: Person;
let omarAtSaras: string;

async function call(token: string, name: string, args: object = {}): Promise<string> {
	const request = mcpRequest(token, "tools/call", { name, arguments: args });
	return (await exports.default.fetch(request)).text();
}

async function asAdmin(sql: string, values: Array<string>): Promise<Array<object>> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		const { rows } = await client.query<object>(sql, values);
		return rows;
	});
}

async function broken(): Promise<never> {
	throw new Error("KV is down");
}

const savedSettings = async ({ orgId }: Person) =>
	asAdmin(
		"SELECT currency, fiscal_year_start_month AS month, sales_threshold::float8 AS threshold FROM company_settings WHERE org_id = $1",
		[orgId],
	);

beforeAll(async () => {
	sara = await connectNewPerson("sara@settings.example");
	bilal = await connectNewPerson("bilal@settings.example");
	noor = await connectNewPerson("noor@settings.example");
	omar = await connectNewPerson("omar@settings.example");
	await addMember(sara.orgId, omar.userId, "member");
	omarAtSaras = (await connectTo(omar.browser, sara.orgId)).access;
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => copyDemo(client, sara.orgId));
});

it("shows the usual values until somebody changes them", async () => {
	const answer = await call(noor.access, "get_company_settings");
	expect(answer).toContain("currency: PKR");
	expect(answer).toContain("financial year starts in month: 7");
	expect(answer).toContain("sales threshold: none");
});

it("lets an admin change them, and every colleague sees it at once", async () => {
	expect(await call(omarAtSaras, "get_company_settings")).toContain("sales threshold: none");
	expect(await call(sara.access, "update_company_settings", { sales_threshold: 50_000 })).toContain(
		"are saved",
	);
	expect(await call(omarAtSaras, "get_company_settings")).toContain("sales threshold: 50000");
	// The settings that nobody named stay as they were.
	expect(await savedSettings(sara)).toEqual([{ currency: "PKR", month: 7, threshold: 50_000 }]);
});

it("refuses a change by a member, and changes nothing", async () => {
	const before = await savedSettings(sara);
	const answer = await call(omarAtSaras, "update_company_settings", { sales_threshold: 1 });
	expect(answer).toContain("403 Forbidden");
	expect(await savedSettings(sara)).toEqual(before);
});

it("keeps one company's settings and their copy away from another", async () => {
	await call(sara.access, "update_company_settings", { sales_threshold: 77_777 });
	await call(sara.access, "get_company_settings");
	expect(await call(bilal.access, "get_company_settings")).not.toContain("77777");
	expect(await env.SETTINGS_CACHE.get(tenantKey(sara, "settings"))).toContain("77777");
	expect(await env.SETTINGS_CACHE.get(tenantKey(bilal, "settings"))).not.toContain("77777");
	const { keys } = await env.SETTINGS_CACHE.list();
	expect(keys.length).toBeGreaterThan(1);
	expect(keys.filter(({ name }) => !name.startsWith("org:"))).toEqual([]);
});

it("doesn't turn old rupees into dollars", async () => {
	const answer = await call(sara.access, "update_company_settings", { currency: "USD" });
	expect(answer).toContain("Nothing was changed");
	expect(await savedSettings(sara)).toMatchObject([{ currency: "PKR" }]);
	expect(await call(sara.access, "get_sales_summary")).toContain("money in PKR");
	expect(await call(sara.access, "list_orders", { limit: 1 })).toContain("Money in PKR");
});

it("lets a new company choose dollars, and writes them on its orders", async () => {
	expect(await call(bilal.access, "update_company_settings", { currency: "USD" })).toContain(
		"currency: USD",
	);
	await asAdmin("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Drinks')", [
		bilal.orgId,
	]);
	await asAdmin(
		"INSERT INTO products (org_id, product_id, category_id, name, current_price) VALUES ($1, 1, 1, 'Tea', 5)",
		[bilal.orgId],
	);
	await asAdmin(
		"INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Corner Shop', 'c@shop.example', 'Austin')",
		[bilal.orgId],
	);
	// An old copy in the cache must not decide the currency of an order.
	await env.SETTINGS_CACHE.put(
		tenantKey(bilal, "settings"),
		JSON.stringify({ currency: "EUR", fiscal_year_start_month: 7, sales_threshold: null }),
	);
	const order = {
		customer: "Corner Shop",
		lines: [{ product: "Tea", quantity: 2 }],
		request_id: crypto.randomUUID(),
	};
	expect(await call(bilal.access, "create_order", order)).toContain("money in USD");
	expect(await asAdmin("SELECT currency FROM orders WHERE org_id = $1", [bilal.orgId])).toEqual([
		{ currency: "USD" },
	]);
	expect(await call(bilal.access, "get_sales_summary")).toContain("money in USD");
	expect(await call(bilal.access, "update_company_settings", { currency: "PKR" })).toContain(
		"Nothing was changed",
	);
});

it("asks for a new threshold when the currency changes", async () => {
	await call(noor.access, "update_company_settings", { sales_threshold: 5000 });
	const answer = await call(noor.access, "update_company_settings", { currency: "USD" });
	expect(answer).toContain("Ask the user for the threshold in USD");
	expect(await savedSettings(noor)).toMatchObject([{ currency: "PKR", threshold: 5000 }]);
	const both = { currency: "USD", sales_threshold: 20 };
	expect(await call(noor.access, "update_company_settings", both)).toContain("are saved");
	expect(await savedSettings(noor)).toMatchObject([{ currency: "USD", threshold: 20 }]);
});

it("never adds up orders in several currencies", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const one =
		"WHERE org_id = $1 AND order_id = (SELECT min(order_id) FROM orders WHERE org_id = $1)";
	await asAdmin(`UPDATE orders SET currency = 'USD' ${one}`, [sara.orgId]);
	const answer = await call(sara.access, "get_sales_summary");
	await asAdmin(`UPDATE orders SET currency = 'PKR' ${one}`, [sara.orgId]);
	expect(answer).toContain("isError");
	expect(answer).not.toContain("revenue:");
});

it.each([
	[{}, "at least one"],
	[{ currency: "XQQ" }, "real currency"],
	[{ currency: "usd" }, "real currency"],
	[{ fiscal_year_start_month: 13 }, "12"],
	[{ sales_threshold: -5 }, "0"],
])("refuses %o", async (change, reason) => {
	const answer = await call(noor.access, "update_company_settings", change);
	expect(answer).toContain("isError");
	expect(answer).toContain(reason);
});

it("still answers when the cache fails", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const { SETTINGS_CACHE } = env;
	Object.assign(env, { SETTINGS_CACHE: { get: broken, put: broken, delete: broken } });
	const changed = await call(omar.access, "update_company_settings", {
		fiscal_year_start_month: 1,
	});
	const shown = await call(omar.access, "get_company_settings");
	env.SETTINGS_CACHE = SETTINGS_CACHE;
	expect(changed).toContain("are saved");
	expect(shown).toContain("starts in month: 1");
});

it("lists only the caller's own companies, and marks the connected one", async () => {
	const answer = await call(omarAtSaras, "list_my_companies");
	expect(answer).toContain("sara's company (member), this connection is for it");
	expect(answer).toContain("omar's company (admin)");
	expect(answer).not.toContain("bilal");
	expect(answer).not.toContain(sara.orgId);
	expect(await call(omar.access, "list_my_companies")).toContain(
		"omar's company (admin), this connection is for it",
	);
});
