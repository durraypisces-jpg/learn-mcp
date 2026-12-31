import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vite-plus/test";
import { CONNECTOR_ROLE, findRoleProblems } from "../scripts/connector-role.ts";
import { DEMO_COMPANY } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { setTenant } from "../src/tenant.ts";

// What the server itself uses: the same test database, but not as the owner.
const connector = env.HYPERDRIVE.connectionString;

// Runs the work and then undoes it, so that no test changes the data for another.
async function tryOut<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
	return withDatabase(url, async (client) => {
		await client.query("BEGIN");
		try {
			return await work(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

describe("the server's login", () => {
	it("is the one that the server uses, in the tests' own database and never Neon", async () => {
		const { rows } = await withDatabase(connector, async (client) =>
			client.query("SELECT current_user AS name, current_setting('neon.branch_id', true) AS neon"),
		);
		expect(rows).toEqual([{ name: CONNECTOR_ROLE, neon: null }]);
	});

	it("has exactly the planned rights, and can't skip row-level security", async () => {
		expect(await withDatabase(env.ADMIN_DATABASE_URL, findRoleProblems)).toEqual([]);
	});

	it.each(["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"])(
		"can read %s",
		async (table) => {
			const { rowCount } = await tryOut(connector, async (client) => {
				await setTenant(client, DEMO_COMPANY);
				return client.query(`SELECT * FROM ${table} LIMIT 1`);
			});
			expect(rowCount).toBe(1);
		},
	);

	it("can add an order with a line", async () => {
		const added = await tryOut(connector, async (client) => {
			await setTenant(client, DEMO_COMPANY);
			await client.query(
				`INSERT INTO orders (org_id, order_id, customer_id, order_date, currency)
				SELECT org_id, 999999, customer_id, '2026-12-30', 'PKR' FROM customers LIMIT 1`,
			);
			return client.query(
				`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
				SELECT o.org_id, o.order_id, p.product_id, 1, p.current_price
				FROM orders AS o JOIN products AS p USING (org_id) WHERE o.order_id = 999999 LIMIT 1`,
			);
		});
		expect(added.rowCount).toBe(1);
	});

	it.each([
		["change a price", "UPDATE products SET current_price = 1"],
		["change an order", "UPDATE orders SET order_date = '2026-01-01'"],
		["delete an order line", "DELETE FROM order_items"],
		[
			"add a customer",
			"INSERT INTO customers (org_id, name, email, city) VALUES ('a', 'b', 'c@d', 'e')",
		],
		["change a rule of a policy", "UPDATE policy_passages SET content = 'b'"],
		["delete a policy", "DELETE FROM policy_documents"],
		["empty a table", "TRUNCATE order_items"],
		["remove a table", "DROP TABLE order_items"],
		["change a table", "ALTER TABLE orders ADD COLUMN note text"],
		["switch off row-level security", "ALTER TABLE orders DISABLE ROW LEVEL SECURITY"],
		["make a table", "CREATE TABLE mine (id int)"],
		["make a temporary table", "CREATE TEMPORARY TABLE mine (id int)"],
		["make a function", "CREATE FUNCTION mine() RETURNS int LANGUAGE sql AS 'SELECT 1'"],
		["give itself more rights", `ALTER ROLE ${CONNECTOR_ROLE} BYPASSRLS`],
		["become the owner", "SET ROLE postgres"],
		["read the list of migrations", "SELECT * FROM schema_migrations"],
		["read the other old tables", "SELECT * FROM staging.orders_2nf"],
	])("can't %s", async (_what, sql) => {
		// 42501 is Postgres's code for "you may not do this".
		await expect(tryOut(connector, async (client) => client.query(sql))).rejects.toMatchObject({
			code: "42501",
		});
	});
});

// Each mistake is made on purpose and then undone, to prove that the check sees it.
describe("the check of the login", () => {
	it.each([
		[`ALTER ROLE ${CONNECTOR_ROLE} BYPASSRLS`, "It skips row-level security."],
		[`GRANT UPDATE ON products TO ${CONNECTOR_ROLE}`, "Too much: public.products UPDATE"],
		[`GRANT TRUNCATE ON orders TO ${CONNECTOR_ROLE}`, "Too much: public.orders TRUNCATE"],
		[`GRANT CREATE ON SCHEMA public TO ${CONNECTOR_ROLE}`, "It can create tables."],
		[`GRANT pg_read_all_data TO ${CONNECTOR_ROLE}`, "It gets rights from another role."],
		[`REVOKE INSERT ON orders FROM ${CONNECTOR_ROLE}`, "Missing: public.orders INSERT"],
	])("notices: %s", async (mistake, problem) => {
		const problems = await tryOut(env.ADMIN_DATABASE_URL, async (client) => {
			await client.query(mistake);
			return findRoleProblems(client);
		});
		expect(problems).toContain(problem);
	});
});
