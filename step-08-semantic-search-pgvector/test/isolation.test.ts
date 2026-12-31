import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Sara runs one shop and Bilal another. Omar also works in Sara's shop, as a
// member, and has his own company too. Only Sara's and Bilal's shops have sales.
let sara: Person;
let bilal: Person;
let omar: Person;
let omarAtSaras: string;

async function call(token: string, name: string, args: object = {}): Promise<string> {
	const request = mcpRequest(token, "tools/call", { name, arguments: args });
	return (await exports.default.fetch(request)).text();
}

const SECRET = "Secret Customer of Sara";

// Every way to read sales. Each one shows the customer's name to its own company.
const READS: Array<[string, object]> = [
	["get_sales_summary", { by: "customer", limit: 50 }],
	["answer_business_question", { question: "largest_orders", limit: 50 }],
	["compare_designs", { question: "customers_by_city" }],
	["list_orders", { limit: 50 }],
];

beforeAll(async () => {
	sara = await connectNewPerson("sara@example.com");
	bilal = await connectNewPerson("bilal@example.com");
	omar = await connectNewPerson("omar@example.com");
	await addMember(sara.orgId, omar.userId, "member");
	omarAtSaras = (await connectTo(omar.browser, sara.orgId)).access;
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, sara.orgId);
		await copyDemo(client, bilal.orgId);
		// Only Sara's City Mart gets the secret name, in the tables and in the sheet.
		await client.query("UPDATE customers SET name = $2 WHERE org_id = $1 AND name = 'City Mart'", [
			sara.orgId,
			SECRET,
		]);
		await client.query(
			"UPDATE staging.flat_sales SET customer_name = $2 WHERE org_id = $1 AND customer_name = 'City Mart'",
			[sara.orgId, SECRET],
		);
	});
});

it.each(READS)("%s %o shows Sara's sales to Sara and to her colleague", async (tool, args) => {
	expect(await call(sara.access, tool, args)).toContain(SECRET);
	expect(await call(omarAtSaras, tool, args)).toContain(SECRET);
});

it.each(READS)("%s %o hides Sara's sales from another company", async (tool, args) => {
	const answer = await call(bilal.access, tool, args);
	expect(answer).toContain("City Mart");
	expect(answer).not.toContain(SECRET);
});

it("keeps Omar's own company apart from Sara's, with the same person signed in", async () => {
	const answer = await call(omar.access, "get_sales_summary", { by: "customer" });
	expect(answer).toContain("no sales data yet");
	expect(answer).not.toContain(SECRET);
});

it("ignores a company or user that the app sends", async () => {
	const answer = await call(bilal.access, "get_sales_summary", {
		by: "customer",
		orgId: sara.orgId,
		org_id: sara.orgId,
		userId: sara.userId,
	});
	expect(answer).not.toContain(SECRET);
});

it("ignores a cursor that was made for another company's orders", async () => {
	const first = await call(sara.access, "list_orders", { customer: SECRET, limit: 1 });
	const cursor = /with cursor: ([\w-]+)/.exec(first)?.[1];
	expect(cursor).toBeDefined();
	const next = await call(bilal.access, "list_orders", { cursor });
	expect(next).toContain("No orders match");
	expect(next).not.toContain("order_id");
});

it("counts only the company's own rows", async () => {
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await client.query(
			"INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Extra', 'extra@shop.example', 'Sukkur')",
			[sara.orgId],
		);
	});
	expect(await call(sara.access, "describe_schema")).toContain("customers (12 rows)");
	expect(await call(bilal.access, "describe_schema")).toContain("customers (11 rows)");
});

it("lets an admin list the members of only their own company", async () => {
	const answer = await call(sara.access, "list_company_members");
	expect(answer).toContain("sara@example.com");
	expect(answer).toContain("omar@example.com");
	expect(answer).not.toContain("bilal@example.com");
});

it("refuses the admin tool to a member, and to an admin who was just demoted", async () => {
	expect(await call(omarAtSaras, "list_company_members")).toContain("403 Forbidden");
	expect(await call(omarAtSaras, "list_company_members")).not.toContain("sara@example.com");

	// The same token, before and after the demotion.
	expect(await call(bilal.access, "list_company_members")).toContain("bilal@example.com");
	await env.AUTH_DB.prepare(`update member set role = 'member' where "userId" = ?`)
		.bind(bilal.userId)
		.run();
	expect(await call(bilal.access, "list_company_members")).toContain("403 Forbidden");
});
