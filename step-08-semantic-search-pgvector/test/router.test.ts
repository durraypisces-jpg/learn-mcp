import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, onTestFinished, vi } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { findRoleProblems } from "../scripts/connector-role.ts";
import { LIVE_DATABASES } from "../scripts/databases.ts";
import { findHoles } from "../scripts/row-security.ts";
import { withDatabase } from "../src/db.ts";
import { salesDatabaseOf } from "../src/sales-database.ts";
import companyToolsSource from "../src/company-tools.ts?raw";
import serverSource from "../src/server.ts?raw";
import type { TenantContext } from "../src/tenant-context.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Rida works for the large retailer, which has its own database. Sana's small
// shop is in the shared one. Each database runs on a server of its own.
let rida: Person;
let sana: Person;

const SHARED = env.ADMIN_DATABASE_URL;
const RETAILER = env.ADMIN_RETAILER_DATABASE_URL;
const NOWHERE = "postgresql://someone:hidden-password@127.0.0.1:1/nothing";

async function call(person: Person, name: string, args: object = {}): Promise<string> {
	const request = mcpRequest(person.access, "tools/call", { name, arguments: args });
	return (await exports.default.fetch(request)).text();
}

async function countOrders(url: string, orgId: string): Promise<number> {
	return withDatabase(url, async (client) => {
		const { rows } = await client.query<{ orders: number }>(
			"SELECT count(*)::int AS orders FROM orders WHERE org_id = $1",
			[orgId],
		);
		return rows[0]?.orders ?? -1;
	});
}

const newOrder = () => ({
	customer: "City Mart",
	lines: [{ product: "Basmati Rice", quantity: 2 }],
	request_id: crypto.randomUUID(),
});

beforeAll(async () => {
	rida = await connectNewPerson("rida@example.com");
	sana = await connectNewPerson("sana@example.com");
	await env.AUTH_DB.prepare(
		"update tenants set tier = 'enterprise', database_binding = 'HYPERDRIVE_RETAILER' where org_id = ?",
	)
		.bind(rida.orgId)
		.run();
	await withDatabase(RETAILER, async (client) => copyDemo(client, rida.orgId));
	await withDatabase(SHARED, async (client) => copyDemo(client, sana.orgId));
});

it("saves and reads the retailer's orders only in the retailer's database", async () => {
	expect(await call(rida, "create_order", newOrder())).toContain("is saved");
	expect(await countOrders(RETAILER, rida.orgId)).toBe(241);
	expect(await countOrders(SHARED, rida.orgId)).toBe(0);
	expect(await call(rida, "list_orders", { limit: 1 })).toContain("241 orders match");
});

it("saves a small shop's orders only in the shared database", async () => {
	expect(await call(sana, "create_order", newOrder())).toContain("is saved");
	expect(await countOrders(SHARED, sana.orgId)).toBe(241);
	expect(await countOrders(RETAILER, sana.orgId)).toBe(0);
});

it("saves nothing and says so when the retailer's database is down", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const { HYPERDRIVE_RETAILER } = env;
	// Also after a failure, so that the next tests get the real database back.
	onTestFinished(() => {
		env.HYPERDRIVE_RETAILER = HYPERDRIVE_RETAILER;
	});
	env.HYPERDRIVE_RETAILER = { ...HYPERDRIVE_RETAILER, connectionString: NOWHERE };
	const answer = await call(rida, "create_order", newOrder());
	const reading = await call(rida, "list_orders");
	const neighbour = await call(sana, "list_orders", { limit: 1 });

	expect(answer).toContain("was not saved");
	expect(answer).toContain("try again in a few minutes");
	expect(reading).toContain("didn't answer");
	expect(answer + reading + JSON.stringify(log.mock.calls)).not.toMatch(/127\.0\.0\.1|password/);
	expect(await countOrders(SHARED, rida.orgId)).toBe(0);
	// The small shops don't notice anything.
	expect(neighbour).toContain("orders match");
});

const retailer: TenantContext = {
	orgId: "org_retailer",
	userId: "user-1",
	role: "admin",
	tier: "enterprise",
	databaseBinding: "HYPERDRIVE_RETAILER",
};

it.each([
	["an enterprise company without a binding in the Worker", { databaseBinding: "HYPERDRIVE_NEW" }],
	["an enterprise company that points at the shared database", { databaseBinding: "HYPERDRIVE" }],
	["a shared company that points at a dedicated database", { tier: "shared" as const }],
	["a binding that is no database", { databaseBinding: "BETTER_AUTH_SECRET" }],
])("opens no database for %s", async (_name, change) => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const work = vi.fn(async () => "reached");
	expect(await salesDatabaseOf({ ...retailer, ...change }, env)(work)).toBeNull();
	expect(work).not.toHaveBeenCalled();
	// The same company with nothing changed does reach its database.
	expect(await salesDatabaseOf(retailer, env)(work)).toBe("reached");
});

it("keeps every rule in the retailer's database too", async () => {
	await withDatabase(RETAILER, async (client) => {
		expect(await findRoleProblems(client)).toEqual([]);
		expect(await findHoles(client)).toEqual([]);
	});
});

it("migrates every sales database that the Worker can reach", () => {
	const bindings = Object.keys(env).filter((name) => name.startsWith("HYPERDRIVE"));
	expect(LIVE_DATABASES.map(({ binding }) => binding).toSorted()).toEqual(bindings.toSorted());
});

it("has no tool code that knows a tier or a database", () => {
	for (const source of [serverSource, companyToolsSource]) {
		expect(source).toContain("registerTool");
		expect(source).not.toMatch(/tier|enterprise|HYPERDRIVE|databaseBinding|connectionString/);
	}
});
