import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { embedProducts, loadPolicies } from "../scripts/load-embeddings.ts";
import { createOrder } from "../src/create-order.ts";
import { withDatabase } from "../src/db.ts";
import { embedderOf } from "../src/embed.ts";
import { readOrderChoices } from "../src/order-form.ts";
import { listOrders } from "../src/orders.ts";
import { splitIntoPassages } from "../src/passages.ts";
import {
	answerQuestion,
	compareDesigns,
	comparisonSchema,
	describeSchema,
	questionSchema,
	summarize,
} from "../src/sales.ts";
import { embedPassages, replaceDocument } from "../src/policies.ts";
import { findProducts, searchPolicies } from "../src/search.ts";
import { partSchema } from "../src/shapes.ts";
import { changeSettings, readSettings } from "../src/settings.ts";
import { runForTenant } from "../src/tenant.ts";
import type { TenantDb } from "../src/tenant.ts";

// Row-level security hides a query that forgot its company filter: the answer is
// still right, and nobody notices. So this test runs the tools' own queries a
// second time with a login that skips the rules. If the answers differ, a query
// leans on the rules alone, and the first of our two walls is missing.

const ORG = "org_query_check";

const embedder = embedderOf(env);
const [embedding = []] = await embedder.embed(["broken food, black tea"]);
const newRules = await embedPassages(embedder, splitIntoPassages("Broken food"));
const asked = { embedding, model: embedder.model, threshold: 0 };

beforeAll(async () => {
	// Next to org_demo, which has the same numbers for its customers and orders.
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, ORG);
		// The other company comes first, so a query without a filter would find that one.
		await client.query(
			"INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ('org_query_other', 'USD', 1), ($1, 'PKR', 4)",
			[ORG],
		);
		await copyDemo(client, "org_query_other");
		for (const orgId of ["org_query_other", ORG]) {
			await loadPolicies(client, embedder, orgId, [
				{ title: "Returns", passages: splitIntoPassages("Broken goods\nA refund\nOpened food") },
			]);
			await embedProducts(client, embedder, orgId);
		}
	});
});

const order = (customer: string, product: string) => ({
	customer,
	lines: [{ product, quantity: 2 }],
	request_id: "7b0c2f0e-5a43-4a55-9d0f-0f6f5f0f6a04",
});

type Ask = (db: TenantDb) => Promise<object | string | null | undefined>;

const QUERIES: Array<[string, Ask]> = [
	...partSchema.options.map((part): (typeof QUERIES)[number] => [
		`get_sales_summary by ${part}`,
		async (db) => summarize(db, part, {}, 50),
	]),
	...questionSchema.options.map((question): (typeof QUERIES)[number] => [
		`answer_business_question ${question}`,
		async (db) => answerQuestion(db, question, {}, 50),
	]),
	...comparisonSchema.options.map((question): (typeof QUERIES)[number] => [
		`compare_designs ${question}`,
		async (db) => compareDesigns(db, question),
	]),
	["describe_schema", describeSchema],
	["search_sales_policy", async (db) => searchPolicies(db, asked)],
	["find_products", async (db) => findProducts(db, asked, 10)],
	[
		"add_policy_document",
		async (db) => {
			const replaced = await replaceDocument(db, "Returns", newRules, embedder.model);
			return { replaced, now: await searchPolicies(db, asked) };
		},
	],
	["get_company_settings", readSettings],
	["update_company_settings", async (db) => changeSettings(db, { sales_threshold: 9 })],
	["list_orders", async (db) => listOrders(db, {}, undefined, 50)],
	["list_orders, largest", async (db) => listOrders(db, { sort: "largest" }, undefined, 50)],
	[
		"list_orders with filters",
		async (db) => listOrders(db, { customer: "mart", product: "tea" }, undefined, 50),
	],
	["list_order_choices", readOrderChoices],
	["create_order", async (db) => createOrder(db, order("City Mart", "Green Tea"))],
	[
		"create_order, sent twice",
		async (db) => {
			await createOrder(db, order("City Mart", "Green Tea"));
			return createOrder(db, order("City Mart", "Green Tea"));
		},
	],
	["create_order, unknown customer", async (db) => createOrder(db, order("City", "Green Tea"))],
	["create_order, unknown product", async (db) => createOrder(db, order("City Mart", "Tea"))],
];

// Runs the queries as ORG and then undoes them, so both logins start from the same data.
async function answerOf(url: string, ask: Ask): ReturnType<Ask> {
	const undo = new Error("undo");
	let answer: Awaited<ReturnType<Ask>>;
	await withDatabase(url, async (client) =>
		runForTenant(client, ORG, "write", async (db) => {
			answer = await ask(db);
			throw undo;
		}),
	).catch((error: unknown) => {
		if (error !== undo) {
			throw error;
		}
	});
	return answer;
}

const countCompanies: Ask = async (db) =>
	db.rows("SELECT count(DISTINCT org_id)::int AS companies FROM orders WHERE $1::text <> ''");

it("really has a login that skips the rules, or the rest would prove nothing", async () => {
	expect(await answerOf(env.HYPERDRIVE.connectionString, countCompanies)).toEqual([
		{ companies: 1 },
	]);
	expect(await answerOf(env.ADMIN_DATABASE_URL, countCompanies)).not.toEqual([{ companies: 1 }]);
});

it.each(QUERIES)("%s filters by company itself", async (_name, ask) => {
	const withRules = await answerOf(env.HYPERDRIVE.connectionString, ask);
	// Null means "no sales data", and text means "bad cursor". Both would prove nothing.
	expect(withRules).toEqual(expect.any(Object));
	expect(await answerOf(env.ADMIN_DATABASE_URL, ask)).toEqual(withRules);
});
