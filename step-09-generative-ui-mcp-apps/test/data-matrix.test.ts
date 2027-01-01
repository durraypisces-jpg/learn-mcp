import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { CONNECTOR_ROLE } from "../scripts/connector-role.ts";
import { copyDemo } from "../scripts/copy-demo.ts";
import { embedProducts, loadPolicies } from "../scripts/load-embeddings.ts";
import { findHoles } from "../scripts/row-security.ts";
import { withDatabase } from "../src/db.ts";
import { embedderOf } from "../src/embed.ts";
import { splitIntoPassages } from "../src/passages.ts";
import { setTenant } from "../src/tenant.ts";
import { TABLE_OWNER } from "./owner.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Acts as one company, and tries to reach another one's rows through every table
// and every tool. The tables and tools are looked up, and not typed in by hand.
// So a new one is tried as well, or the test fails until somebody adds it.

const TABLES = [
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
	"company_settings",
	"policy_documents",
	"policy_passages",
	"staging.flat_sales",
	"staging.sales_1nf",
	"staging.orders_2nf",
	"staging.products_2nf",
	"staging.order_lines_2nf",
];

// Every name that belongs to Sara's company gets this word in it.
const MARK = "ONLY-SARA";

const ownerUrl = new URL(env.ADMIN_DATABASE_URL);
ownerUrl.username = TABLE_OWNER;
const LOGINS = { owner: ownerUrl.href, connector: env.HYPERDRIVE.connectionString };

let sara: Person;
let bilal: Person;

// One transaction as one company, or as nobody. It is always undone.
async function as<T>(
	login: keyof typeof LOGINS,
	orgId: string | null,
	work: (client: Client) => Promise<T>,
): Promise<T> {
	return withDatabase(LOGINS[login], async (client) => {
		await client.query("BEGIN");
		try {
			if (orgId !== null) {
				await setTenant(client, orgId);
			}
			return await work(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

async function companiesIn(client: Client, table: string): Promise<Array<string>> {
	const { rows } = await client.query<{ org_id: string }>(
		`SELECT DISTINCT org_id FROM ${table} ORDER BY 1`,
	);
	return rows.map((row) => row.org_id);
}

async function call(person: Person, name: string, args: object): Promise<string> {
	const request = mcpRequest(person.access, "tools/call", { name, arguments: args });
	return (await exports.default.fetch(request)).text();
}

beforeAll(async () => {
	sara = await connectNewPerson("sara@matrix.example");
	bilal = await connectNewPerson("bilal@matrix.example");
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		for (const { orgId } of [sara, bilal]) {
			await copyDemo(client, orgId);
			await client.query(
				"INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ($1, 'PKR', 7)",
				[orgId],
			);
			await loadPolicies(client, embedderOf(env), orgId, [
				{ title: "Discounts", passages: splitIntoPassages("1. A discount for new customers.") },
			]);
			// The other old designs are never copied for a company, so the test does it.
			for (const table of TABLES.filter((name) => /_[12]nf$/.test(name))) {
				await client.query(
					`INSERT INTO ${table}
					SELECT (jsonb_populate_record(old, jsonb_build_object('org_id', $1::text))).*
					FROM ${table} AS old WHERE org_id = 'org_demo'`,
					[orgId],
				);
			}
		}
		for (const change of [
			"customers SET name = name || $2",
			"categories SET name = name || $2",
			"products SET name = name || $2",
			"products SET description = description || $2",
			"policy_documents SET title = title || $2",
			"policy_passages SET content = content || $2",
			"staging.flat_sales SET customer_name = customer_name || $2, product = product || $2",
		]) {
			await client.query(`UPDATE ${change} WHERE org_id = $1`, [sara.orgId, ` ${MARK}`]);
		}
		for (const { orgId } of [sara, bilal]) {
			await embedProducts(client, embedderOf(env), orgId);
		}
	});
});

describe("the tables", () => {
	it("are all in this test", async () => {
		const found = await withDatabase(env.ADMIN_DATABASE_URL, async (client) =>
			client.query<{ name: string }>(
				`SELECT oid::regclass::text AS name FROM pg_class
				WHERE relkind IN ('r', 'p') AND relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
					AND relname <> 'schema_migrations'`,
			),
		);
		expect(found.rows.map((row) => row.name).toSorted()).toEqual(TABLES.toSorted());
	});

	it("have no holes that Postgres knows of", async () => {
		expect(await withDatabase(env.ADMIN_DATABASE_URL, findHoles)).toEqual([]);
	});

	it.each(TABLES)(
		"%s has rows of both companies, or the rest would prove nothing",
		async (table) => {
			const companies = await withDatabase(env.ADMIN_DATABASE_URL, async (client) =>
				companiesIn(client, table),
			);
			expect(companies).toEqual(expect.arrayContaining([sara.orgId, bilal.orgId]));
		},
	);

	it.each(TABLES)("%s shows a company only its own rows, and nobody none", async (table) => {
		const read = async (client: Client) => companiesIn(client, table);
		expect(await as("owner", bilal.orgId, read)).toEqual([bilal.orgId]);
		expect(await as("owner", null, read)).toEqual([]);
		expect(await as("owner", "", read)).toEqual([]);
	});

	it.each(TABLES.slice(0, 9))("%s does the same for the server's login", async (table) => {
		const read = async (client: Client) => companiesIn(client, table);
		expect(await as("connector", bilal.orgId, read)).toEqual([bilal.orgId]);
		expect(await as("connector", null, read)).toEqual([]);
		expect(await as("connector", "", read)).toEqual([]);
	});

	it.each(TABLES)("%s refuses a new row for another company", async (table) => {
		await expect(
			as("owner", bilal.orgId, async (client) =>
				client.query(
					`INSERT INTO ${table}
					SELECT (jsonb_populate_record(own, jsonb_build_object('org_id', $1::text))).*
					FROM ${table} AS own LIMIT 1`,
					[sara.orgId],
				),
			),
		).rejects.toThrow("violates row-level security policy");
	});

	it.each(TABLES)("%s refuses to hand a row to another company", async (table) => {
		await expect(
			as("owner", bilal.orgId, async (client) =>
				client.query(`UPDATE ${table} SET org_id = $1`, [sara.orgId]),
			),
		).rejects.toThrow("violates row-level security policy");
	});

	it.each(TABLES)("%s changes and deletes nothing of another company", async (table) => {
		for (const sql of [`UPDATE ${table} SET org_id = org_id`, `DELETE FROM ${table}`]) {
			const { rowCount } = await as("owner", bilal.orgId, async (client) =>
				client.query(`${sql} WHERE org_id = $1`, [sara.orgId]),
			);
			expect(rowCount).toBe(0);
		}
	});

	it.each([
		[
			"orders",
			"(org_id, order_id, customer_id, order_date, currency) VALUES ($1, 999999, 1, '2026-12-30', 'PKR')",
		],
		["policy_documents", "(org_id, title) VALUES ($1, 'Delivery policy')"],
		["company_settings", "(org_id, currency, fiscal_year_start_month) VALUES ($1, 'PKR', 7)"],
		[
			"order_items",
			"(org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 999999, 1, 1, 1)",
		],
	])("%s refuses the server's login a row for another company", async (table, values) => {
		await expect(
			as("connector", bilal.orgId, async (client) =>
				client.query(`INSERT INTO ${table} ${values}`, [sara.orgId]),
			),
		).rejects.toThrow("violates row-level security policy");
	});

	// Hyperdrive gives one connection to many requests, one after the other.
	it("forget the company between two requests on one connection", async () => {
		await withDatabase(LOGINS.connector, async (client) => {
			for (const { orgId } of [sara, bilal, sara]) {
				await client.query("BEGIN");
				await setTenant(client, orgId);
				expect(await companiesIn(client, "orders")).toEqual([orgId]);
				await client.query("COMMIT");
				expect(await companiesIn(client, "orders")).toEqual([]);
			}
		});
	});
});

// How to call each tool, and a text that proves that a company sees its own data.
const CALLS: Record<string, { args: object; own: string }> = {
	get_sales_summary: { args: { by: "customer", limit: 50 }, own: "City Mart" },
	answer_business_question: { args: { question: "largest_orders", limit: 50 }, own: "City Mart" },
	list_orders: { args: { limit: 50 }, own: "City Mart" },
	compare_designs: { args: { question: "order_lines_by_product" }, own: "Green Tea" },
	describe_schema: { args: {}, own: "customers (11 rows)" },
	search_sales_policy: {
		args: { question: "discount for new customers" },
		own: "Discounts, line 1",
	},
	find_products: { args: { description: "strong black tea", limit: 10 }, own: "Black Tea" },
	add_policy_document: {
		args: { title: "Delivery policy", text: "1. We deliver in the city only." },
		own: "is saved",
	},
	open_order_form: { args: { customer: "City Mart" }, own: "nothing is saved yet" },
	list_order_choices: { args: {}, own: "City Mart" },
	list_my_companies: { args: {}, own: "bilal's company" },
	get_company_settings: { args: {}, own: "currency: PKR" },
	update_company_settings: { args: { fiscal_year_start_month: 7 }, own: "currency: PKR" },
	invite_member: { args: { email: "new@matrix.example" }, own: "new@matrix.example is invited" },
	remove_member: { args: { email: "nobody@matrix.example" }, own: "Nobody in this company" },
	list_company_members: { args: {}, own: "bilal@matrix.example" },
	create_order: {
		args: {
			customer: "City Mart",
			lines: [{ product: "Green Tea", quantity: 1 }],
			request_id: "7b0c2f0e-5a43-4a55-9d0f-0f6f5f0f6a01",
		},
		own: "City Mart",
	},
};

describe("the tools", () => {
	it("are all in this test", async () => {
		const response = await exports.default.fetch(mcpRequest(bilal.access, "tools/list"));
		const body = await response.text();
		const data = body.split("\n").find((line) => line.startsWith("data: "));
		const { result } = z
			.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
			.parse(JSON.parse(data?.slice(6) ?? body));
		expect(result.tools.map((tool) => tool.name).toSorted()).toEqual(Object.keys(CALLS).toSorted());
	});

	it.each(Object.entries(CALLS))(
		"%s shows a company its own data, and nothing of another",
		async (name, { args, own }) => {
			const answer = await call(bilal, name, args);
			expect(answer).toContain(own);
			expect(answer).not.toContain(MARK);
			expect(answer).not.toContain("sara@matrix.example");
			expect(answer).not.toContain(sara.orgId);
		},
	);

	// If the two answers differed, Bilal could find out who Sara's customers are.
	it.each([
		["list_orders", (name: string) => ({ customer: name })],
		["list_orders", (name: string) => ({ product: name })],
		[
			"create_order",
			(name: string) => ({
				customer: name,
				lines: [{ product: "Green Tea", quantity: 1 }],
				request_id: "7b0c2f0e-5a43-4a55-9d0f-0f6f5f0f6a02",
			}),
		],
		[
			"create_order",
			(name: string) => ({
				customer: "City Mart",
				lines: [{ product: name, quantity: 1 }],
				request_id: "7b0c2f0e-5a43-4a55-9d0f-0f6f5f0f6a03",
			}),
		],
	])("%s says the same about another company's name as about no name at all", async (tool, ask) => {
		const nobody = "NOBODY-HAS-IT";
		const others = await call(bilal, tool, ask(MARK));
		const missing = await call(bilal, tool, ask(nobody));
		expect(others.replaceAll(MARK, nobody)).toBe(missing);
	});
});

// Each hole is made on purpose in a new table and then undone, to prove that the check sees it.
describe("the check for holes", () => {
	const RULE = "org_id = current_setting('app.tenant_id', true)";
	const NOTES = `
		CREATE TABLE notes (org_id text, id int, PRIMARY KEY (org_id, id));
		ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
		ALTER TABLE notes FORCE ROW LEVEL SECURITY;
		CREATE POLICY own_company ON notes USING (${RULE}) WITH CHECK (${RULE});
		REVOKE TRUNCATE ON notes FROM CURRENT_USER;`;

	async function holesAfter(mistake: string): Promise<Array<string>> {
		return withDatabase(LOGINS.owner, async (client) => {
			await client.query("BEGIN");
			try {
				await client.query(NOTES + mistake);
				return await findHoles(client);
			} finally {
				await client.query("ROLLBACK");
			}
		});
	}

	it("finds nothing wrong with a new table that follows the rules", async () => {
		expect(await holesAfter("")).toEqual([]);
	});

	it.each([
		["ALTER TABLE notes DISABLE ROW LEVEL SECURITY", "has row-level security switched off"],
		[
			"ALTER TABLE notes NO FORCE ROW LEVEL SECURITY",
			"does not force row-level security on its owner",
		],
		["DROP POLICY own_company ON notes", "has 0 policies, and not exactly one"],
		["CREATE POLICY second ON notes USING (true)", "has 2 policies, and not exactly one"],
		[
			"ALTER POLICY own_company ON notes WITH CHECK (true)",
			": the policy own_company is not our rule for every role and command",
		],
		[
			`ALTER POLICY own_company ON notes TO ${CONNECTOR_ROLE}`,
			": the policy own_company is not our rule for every role and command",
		],
		["DROP TABLE notes; CREATE TABLE notes (id int)", "has no org_id column"],
		[
			"ALTER TABLE notes ADD CONSTRAINT one_id UNIQUE (id)",
			": the key one_id does not have the company in it",
		],
		[
			"CREATE UNIQUE INDEX one_index ON notes (id)",
			": the unique index one_index does not have the company in it",
		],
		["GRANT TRUNCATE ON notes TO CURRENT_USER", "can be emptied with TRUNCATE by its owner"],
	])("notices: %s", async (mistake, hole) => {
		const space = hole.startsWith(":") ? "" : " ";
		expect(await holesAfter(mistake)).toContain(`notes${space}${hole}`);
	});

	it.each([
		["VIEW", "copied is a view that reads with the rights of its owner"],
		["MATERIALIZED VIEW", "copied is a view that reads with the rights of its owner"],
	])("notices a %s that the server may read", async (kind, hole) => {
		const mistake = `CREATE ${kind} copied AS SELECT * FROM notes; GRANT SELECT ON copied TO ${CONNECTOR_ROLE}`;
		expect(await holesAfter(mistake)).toContain(hole);
	});

	it("allows a view that reads with the rights of the one who asks", async () => {
		const view = `CREATE VIEW copied WITH (security_invoker = true) AS SELECT * FROM notes;
			GRANT SELECT ON copied TO ${CONNECTOR_ROLE}`;
		expect(await holesAfter(view)).toEqual([]);
	});

	it("notices a function that runs with the rights of its owner", async () => {
		const mistake =
			"CREATE FUNCTION count_all() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM public.notes'";
		expect(await holesAfter(mistake)).toContain(
			"count_all() is a function that runs with the rights of its owner",
		);
	});
});
