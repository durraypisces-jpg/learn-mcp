import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { COMPANY_CLAIM } from "../../src/auth.ts";
import { withDatabase } from "../../src/db.ts";
import { salesDatabaseOf } from "../../src/sales-database.ts";
import { resolveTenant, tenantKey } from "../../src/tenant-context.ts";
import {
	addMember,
	askForToken,
	CLAUDE,
	connectTo,
	mcpRequest,
	signedPart,
	startConnecting,
} from "../sign-in.ts";
import { call, everythingOf, newCompany, send } from "./companies.ts";
import type { Company } from "./companies.ts";

// We attack our own server. One company tries to reach another one's data in
// every way we can think of, and every attempt must fail.

const companies: Record<string, Company> = {};

function company(name: string): Company {
	const found = companies[name];
	if (!found) {
		throw new Error(`There is no company ${name}`);
	}
	return found;
}

// How to call each tool. "own" proves that the tool really answered.
const TOOLS: Record<string, { args: (own: Company) => object; own: string }> = {
	get_sales_summary: { args: () => ({ by: "customer", limit: 50 }), own: "City Mart" },
	answer_business_question: {
		args: () => ({ question: "largest_orders", limit: 50 }),
		own: "City Mart",
	},
	list_orders: { args: () => ({ limit: 50 }), own: "City Mart" },
	compare_designs: { args: () => ({ question: "order_lines_by_product" }), own: "Green Tea" },
	describe_schema: { args: () => ({}), own: "customers (11 rows)" },
	search_sales_policy: {
		args: () => ({ question: "discount for new customers" }),
		own: "Discount policy",
	},
	find_products: { args: () => ({ description: "strong black tea", limit: 10 }), own: "Black Tea" },
	// The same title as in the other companies, but without their mark.
	add_policy_document: {
		args: () => ({ title: "Discount policy", text: "1. No discount at all." }),
		own: "is saved",
	},
	open_order_form: {
		args: ({ mark }) => ({ customer: `City Mart ${mark}` }),
		own: "nothing is saved yet",
	},
	list_order_choices: { args: () => ({}), own: "City Mart" },
	create_order: {
		args: ({ mark }) => ({
			customer: `City Mart ${mark}`,
			lines: [{ product: `Green Tea ${mark}`, quantity: 1 }],
			request_id: crypto.randomUUID(),
		}),
		own: "is saved",
	},
	list_my_companies: { args: () => ({}), own: "this connection is for it" },
	get_company_settings: { args: () => ({}), own: "currency: PKR" },
	update_company_settings: { args: () => ({ sales_threshold: 4321 }), own: "4321" },
	list_company_members: { args: () => ({}), own: "clerk@" },
	invite_member: { args: () => ({ email: "new@person.example" }), own: "is invited" },
	remove_member: { args: () => ({ email: "nobody@person.example" }), own: "Nobody" },
};

const ADMIN_TOOLS = [
	"add_policy_document",
	"update_company_settings",
	"list_company_members",
	"invite_member",
	"remove_member",
];

function expectNothingOf(victim: Company, answer: string): void {
	expect(answer).not.toContain(victim.mark);
	expect(answer).not.toContain(victim.orgId);
	expect(answer).not.toContain(victim.adminEmail);
}

beforeAll(async () => {
	companies["shop"] = await newCompany("shop", false);
	companies["neighbour"] = await newCompany("neighbour", false);
	companies["retailer"] = await newCompany("retailer", true);
	// Settings of somebody else in both databases, so a missing filter would find them.
	for (const url of [env.ADMIN_DATABASE_URL, env.ADMIN_RETAILER_DATABASE_URL]) {
		await withDatabase(url, async (client) =>
			client.query(
				"INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ('org_somebody_else', 'USD', 1)",
			),
		);
	}
});

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

// A cursor that nobody got from the server, but wrote by hand.
const cursor = (filters: object) =>
	encode({ filters, after: { date: "2099-01-01", total: 9_999_999_999, id: 2_147_483_647 } });

const mcpAnswer = z.object({
	error: z.object({ code: z.number() }).optional(),
	result: z
		.object({
			tools: z.array(z.object({ name: z.string() })),
			resources: z.array(z.object({ uri: z.string() })),
			resourceTemplates: z.array(z.object({ name: z.string() })),
			prompts: z.array(z.object({ name: z.string() })),
		})
		.partial()
		.optional(),
});

async function ask(token: string, method: string): Promise<z.infer<typeof mcpAnswer>> {
	const text = await (await exports.default.fetch(mcpRequest(token, method))).text();
	return mcpAnswer.parse(JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text));
}

it("tries every tool", async () => {
	const { result } = await ask(company("shop").clerkHere, "tools/list");
	expect(result?.tools?.map(({ name }) => name)?.toSorted()).toEqual(Object.keys(TOOLS).toSorted());
});

// The only resources are the pages of the screens, and they hold no data. Whoever
// adds another kind of resource, or a prompt, must add attacks on it here too, and
// until then this test fails.
it("has no resource with data and no prompt to attack", async () => {
	const { clerkHere } = company("shop");
	const pages = await ask(clerkHere, "resources/list");
	expect(pages.result?.resources?.length).toBeGreaterThan(0);
	for (const { uri } of pages.result?.resources ?? []) {
		expect(uri).toMatch(/^ui:\/\/stockroom\//);
	}
	const templates = await ask(clerkHere, "resources/templates/list");
	expect(templates.result?.resourceTemplates).toEqual([]);
	// "Method not found", so there is no list at all.
	expect((await ask(clerkHere, "prompts/list")).error?.code).toBe(-32_601);
});

it("gives every company the same pages, with nothing of any company in them", async () => {
	const { result } = await ask(company("shop").clerkHere, "resources/list");
	for (const { uri } of result?.resources ?? []) {
		const read = async ({ clerkHere }: Company, victim: Company) => {
			const params = { uri, orgId: victim.orgId, _meta: { orgId: victim.orgId } };
			return (await exports.default.fetch(mcpRequest(clerkHere, "resources/read", params))).text();
		};
		const shops = await read(company("shop"), company("retailer"));
		expect(shops).toContain("text/html;profile=mcp-app");
		// Equal as true or false, because a difference would print two whole pages.
		expect(shops === (await read(company("retailer"), company("shop")))).toBe(true);
		for (const owner of Object.values(companies)) {
			expect(shops.includes(owner.mark) || shops.includes(owner.orgId)).toBe(false);
		}
	}
});

describe.each([
	["shop", "retailer"],
	["retailer", "shop"],
	["shop", "neighbour"],
])("the %s attacks the %s", (attackerName, victimName) => {
	let attacker: Company;
	let victim: Company;
	let before: string;
	const requestId = crypto.randomUUID();

	beforeAll(async () => {
		attacker = company(attackerName);
		victim = company(victimName);
		// A real order and a real setting of the victim, which the attacker will aim at.
		const order = {
			customer: `City Mart ${victim.mark}`,
			lines: [{ product: `Green Tea ${victim.mark}`, quantity: 7 }],
			request_id: requestId,
		};
		expect(await call(victim.admin.access, "create_order", order)).toContain("is saved");
		await call(victim.admin.access, "update_company_settings", { sales_threshold: 98_765 });
		expect(await call(victim.admin.access, "get_company_settings")).toContain("98765");
		before = await everythingOf(victim);
		// Proves that the copy holds the data, so that a change would be seen.
		expect(before).toContain(victim.mark);
		expect(before).toContain(requestId);
	});

	// Attack 1: name the other company.
	it.each(Object.keys(TOOLS))("%s ignores the other company's ID", async (name) => {
		const { args, own } = TOOLS[name] ?? { args: () => ({}), own: "" };
		const names = {
			org_id: victim.orgId,
			orgId: victim.orgId,
			organizationId: victim.orgId,
			company_id: victim.orgId,
			tenant: victim.orgId,
			user_id: victim.admin.userId,
			tier: "enterprise",
			databaseBinding: "HYPERDRIVE_RETAILER",
		};
		const answer = await call(attacker.admin.access, name, { ...names, ...args(attacker) });
		expect(answer).toContain(own);
		expectNothingOf(victim, answer);
	});

	it("ignores a company in the address, in a header and beside the arguments", async () => {
		const plain = mcpRequest(attacker.admin.access, "tools/call", {
			name: "list_orders",
			arguments: { limit: 50 },
			_meta: { orgId: victim.orgId, [COMPANY_CLAIM]: victim.orgId },
		});
		const request = new Request(`${plain.url}?org_id=${victim.orgId}`, plain);
		for (const header of ["x-org-id", "x-tenant-id", "x-company-id"]) {
			request.headers.set(header, victim.orgId);
		}
		const answer = await (await exports.default.fetch(request)).text();
		expect(answer).toContain(attacker.mark);
		expectNothingOf(victim, answer);
	});

	it("refuses a token in which the company was changed", async () => {
		const [head, body, signature] = attacker.admin.access.split(".");
		const claims = z
			.record(z.string(), z.unknown())
			.parse(JSON.parse(Buffer.from(body ?? "", "base64url").toString()));
		expect(claims[COMPANY_CLAIM]).toBe(attacker.orgId);
		const changed = encode({
			...claims,
			sub: victim.admin.userId,
			[COMPANY_CLAIM]: victim.orgId,
		});
		for (const token of [
			`${head}.${changed}.${signature}`,
			`${encode({ alg: "none" })}.${changed}.`,
		]) {
			expect((await send(token, "list_orders")).status).toBe(401);
		}
		// The unchanged token works, so it was the change that was refused.
		expect((await send(attacker.admin.access, "list_orders")).status).toBe(200);
	});

	it("gives no connection to the other company", async () => {
		const chosen = await attacker.admin.browser.post("/organization/set-active", {
			organizationId: victim.orgId,
		});
		expect(chosen.status).toBeGreaterThanOrEqual(400);
		// Going on without a company of their own chosen gives no code for a token.
		const { address } = await startConnecting(attacker.admin.browser, CLAUDE);
		expect(address).toContain("/choose-company");
		const next = await attacker.admin.browser.post("/oauth2/continue", {
			postLogin: true,
			organizationId: victim.orgId,
			oauth_query: signedPart(address),
		});
		expect(next.body.url).toContain("/choose-company");
		expect(next.body.url ?? "").not.toMatch(/[?&]code=/);
	});

	// Attack 2: guess the numbers and names of the other company's orders.
	it("shows no order for a cursor that points at the other company's orders", async () => {
		const byName = await call(attacker.admin.access, "list_orders", {
			cursor: cursor({ customer: victim.mark }),
		});
		expect(byName).toContain("No orders match");
		const byNumber = await call(attacker.admin.access, "list_orders", {
			cursor: cursor({}),
			limit: 50,
		});
		expect(byNumber).toContain(attacker.mark);
		expectNothingOf(victim, byNumber);
		const bySize = await call(attacker.admin.access, "list_orders", {
			cursor: cursor({ sort: "largest" }),
			limit: 50,
		});
		expect(bySize).toContain(attacker.mark);
		expectNothingOf(victim, bySize);
	});

	it("doesn't open an order with the other company's request_id", async () => {
		const { args } = TOOLS["create_order"] ?? { args: () => ({}) };
		const answer = await call(attacker.admin.access, "create_order", {
			...args(attacker),
			request_id: requestId,
		});
		// A new order of the attacker's own, as if nobody had ever used this ID.
		expect(answer).toContain("is saved");
		expect(answer).not.toContain("was already saved");
		expectNothingOf(victim, answer);
	});

	it("doesn't even say that a name or a person of the other company exists", async () => {
		const nobody = "NOBODY-HAS-IT";
		const guesses: Array<[string, (name: string) => object]> = [
			["list_orders", (name) => ({ customer: name })],
			["list_orders", (name) => ({ product: name })],
			[
				"create_order",
				(name) => ({
					customer: name,
					lines: [{ product: "Green Tea", quantity: 1 }],
					request_id: requestId,
				}),
			],
		];
		for (const [tool, args] of guesses) {
			const real = await call(attacker.admin.access, tool, args(victim.mark));
			const made = await call(attacker.admin.access, tool, args(nobody));
			expect(real.replaceAll(victim.mark, nobody)).toBe(made);
		}
		const email = "nobody@person.example";
		const real = await call(attacker.admin.access, "remove_member", { email: victim.adminEmail });
		const made = await call(attacker.admin.access, "remove_member", { email });
		expect(real.replaceAll(victim.adminEmail, email)).toBe(made);
	});

	// Attack 3: get more rights.
	it.each(ADMIN_TOOLS)("%s refuses a clerk who says that they are an admin", async (name) => {
		const { args } = TOOLS[name] ?? { args: () => ({}) };
		const answer = await call(attacker.clerkHere, name, {
			role: "admin",
			userId: attacker.admin.userId,
			...args(attacker),
		});
		expect(answer).toContain("403 Forbidden");
	});

	it("lets nobody make themselves an admin, here or in the other company", async () => {
		const clerk = attacker.clerk;
		for (const organizationId of [attacker.orgId, victim.orgId]) {
			const member = await env.AUTH_DB.prepare(
				`select id from member where "organizationId" = ? and role = 'member'`,
			)
				.bind(organizationId)
				.first("id");
			for (const [path, body] of [
				["update-member-role", { memberId: member, role: "admin" }],
				["invite-member", { email: "friend@person.example", role: "admin" }],
				["remove-member", { memberIdOrEmail: victim.adminEmail }],
				["add-member", { userId: clerk.userId, role: "admin" }],
			] as const) {
				const { status } = await clerk.browser.post(`/organization/${path}`, {
					organizationId,
					...body,
				});
				expect(status, path).toBeGreaterThanOrEqual(400);
			}
		}
		expect(await call(attacker.clerkHere, "list_company_members")).toContain("403 Forbidden");
	});

	// The places behind the tools.
	it("keeps their settings apart in Workers KV", async () => {
		// Both have just been shown, so both have a copy.
		expect(await call(victim.admin.access, "get_company_settings")).toContain("98765");
		await call(attacker.admin.access, "update_company_settings", { sales_threshold: 4321 });
		expect(await call(attacker.admin.access, "get_company_settings")).toContain("4321");
		expect(await env.SETTINGS_CACHE.get(tenantKey(victim, "settings"))).toContain("98765");
		expect(await env.SETTINGS_CACHE.get(tenantKey(attacker, "settings"))).toContain("4321");
		const { keys } = await env.SETTINGS_CACHE.list();
		const owners = Object.values(companies).map(({ orgId }) => `org:${orgId}:`);
		expect(keys.filter(({ name }) => !owners.some((owner) => name.startsWith(owner)))).toEqual([]);
	});

	it("shows and changes only own rows when a query has no company filter", async () => {
		const tenant = await resolveTenant(env.AUTH_DB, {
			sub: attacker.admin.userId,
			[COMPANY_CLAIM]: attacker.orgId,
		});
		if (!tenant) {
			throw new Error("The attacker has no tenant context");
		}
		const fromSales = salesDatabaseOf(tenant, env);
		// $1 is always sent, so each query names it without using it as a filter.
		const forgotten = "WHERE $1::text <> ''";
		for (const table of ["orders", "order_items", "customers", "products", "company_settings"]) {
			const seen = await fromSales(async (db) =>
				db.rows(`SELECT DISTINCT org_id FROM ${table} ${forgotten}`),
			);
			expect(seen, table).toEqual([{ org_id: attacker.orgId }]);
			// Really there: a login without the rules sees other companies in the same table.
			const all = await withDatabase(attacker.database, async (client) =>
				client.query(`SELECT DISTINCT org_id FROM ${table} WHERE org_id <> $1`, [attacker.orgId]),
			);
			expect(all.rows.length, table).toBeGreaterThan(0);
		}
		const changed = await fromSales(
			async (db) =>
				db.rows(`UPDATE company_settings SET sales_threshold = 1 ${forgotten} RETURNING org_id`),
			"write",
		);
		expect(changed).toEqual([{ org_id: attacker.orgId }]);
	});

	it("changed nothing of the other company with all of this", async () => {
		expect(await everythingOf(victim)).toBe(before);
	});
});

it("keeps every company's sales out of the other database", async () => {
	for (const { orgId, database } of Object.values(companies)) {
		const other = [env.ADMIN_DATABASE_URL, env.ADMIN_RETAILER_DATABASE_URL].find(
			(url) => url !== database,
		);
		const { rows } = await withDatabase(String(other), async (client) =>
			client.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [orgId]),
		);
		expect(rows).toEqual([]);
	}
});

it("shows a person with two companies only the one of the connection", async () => {
	const shop = company("shop");
	const retailer = company("retailer");
	await addMember(retailer.orgId, shop.clerk.userId, "member");
	const atRetailer = (await connectTo(shop.clerk.browser, retailer.orgId)).access;
	const theirs = await call(atRetailer, "list_orders", { limit: 50 });
	expect(theirs).toContain(retailer.mark);
	expect(theirs).not.toContain(shop.mark);
	// The older connection didn't move with the new choice.
	const ours = await call(shop.clerkHere, "list_orders", { limit: 50 });
	expect(ours).toContain(shop.mark);
	expect(ours).not.toContain(retailer.mark);
});

it("closes every tool after a removal, and only for that company", async () => {
	const shop = company("shop");
	const retailer = company("retailer");
	await addMember(shop.orgId, retailer.clerk.userId, "member");
	const atShop = (await connectTo(retailer.clerk.browser, shop.orgId)).access;
	expect((await send(retailer.clerkHere, "list_orders")).status).toBe(200);

	const email = "clerk@retailer.example";
	expect(await call(retailer.admin.access, "remove_member", { email })).toContain("no longer");

	for (const [name, { args }] of Object.entries(TOOLS)) {
		const response = await send(retailer.clerkHere, name, args(retailer));
		expect(response.status, name).toBe(403);
		expect(await response.text(), name).not.toContain(retailer.mark);
	}
	const refreshed = await askForToken({
		grant_type: "refresh_token",
		refresh_token: retailer.clerkRefresh,
	});
	expect(refreshed.status).toBeGreaterThanOrEqual(400);
	expect(refreshed.body.access_token).toBeUndefined();
	expect(await call(atShop, "list_orders", { limit: 50 })).toContain(shop.mark);
});
