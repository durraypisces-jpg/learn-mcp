import { env, exports } from "cloudflare:workers";
import { copyDemo } from "../../scripts/copy-demo.ts";
import { embedProducts, loadPolicies } from "../../scripts/load-embeddings.ts";
import { withDatabase } from "../../src/db.ts";
import { embedderOf } from "../../src/embed.ts";
import { splitIntoPassages } from "../../src/passages.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "../sign-in.ts";
import type { Person } from "../sign-in.ts";

// Three made-up companies. The shop and its neighbour share one database, and
// the retailer has its own. Each has an admin and a clerk.
export type Company = {
	orgId: string;
	admin: Person;
	clerk: Person;
	// The clerk's connection to this company, not to the clerk's own one.
	clerkHere: string;
	clerkRefresh: string;
	adminEmail: string;
	// This word is in every name of the company, so a leak is easy to see.
	mark: string;
	// The company's sales database, for a login that skips all the rules.
	database: string;
};

export async function send(token: string, name: string, args: object = {}): Promise<Response> {
	return exports.default.fetch(mcpRequest(token, "tools/call", { name, arguments: args }));
}

export async function call(token: string, name: string, args: object = {}): Promise<string> {
	return (await send(token, name, args)).text();
}

export async function newCompany(name: string, isDedicated: boolean): Promise<Company> {
	const mark = `ONLY-${name.toUpperCase()}`;
	const adminEmail = `admin@${name}.example`;
	const admin = await connectNewPerson(adminEmail);
	const clerk = await connectNewPerson(`clerk@${name}.example`);
	const { orgId } = admin;
	await addMember(orgId, clerk.userId, "member");
	if (isDedicated) {
		await env.AUTH_DB.prepare(
			"update tenants set tier = 'enterprise', database_binding = 'HYPERDRIVE_RETAILER' where org_id = ?",
		)
			.bind(orgId)
			.run();
	}
	const database = isDedicated ? env.ADMIN_RETAILER_DATABASE_URL : env.ADMIN_DATABASE_URL;
	await withDatabase(database, async (client) => {
		await copyDemo(client, orgId);
		await loadPolicies(client, embedderOf(env), orgId, [
			{
				title: "Discount policy",
				passages: splitIntoPassages("1. New customers get a discount of at most 5%."),
			},
		]);
		for (const change of [
			"customers SET name = name || $2",
			"categories SET name = name || $2",
			"products SET name = name || $2",
			"products SET description = description || $2",
			"policy_documents SET title = title || $2",
			"policy_passages SET content = content || $2",
			"staging.flat_sales SET customer_name = customer_name || $2, product = product || $2",
		]) {
			await client.query(`UPDATE ${change} WHERE org_id = $1`, [orgId, ` ${mark}`]);
		}
		await embedProducts(client, embedderOf(env), orgId);
	});
	const { access: clerkHere, refresh: clerkRefresh } = await connectTo(clerk.browser, orgId);
	return { orgId, admin, clerk, clerkHere, clerkRefresh, adminEmail, mark, database };
}

// Everything that a company has: its sales, its settings and its people. Two
// equal texts mean that nobody changed anything in between.
export async function everythingOf({ orgId, database }: Company): Promise<string> {
	const sales = await withDatabase(database, async (client) => {
		const tables = await client.query<{ name: string }>(
			`SELECT attrelid::regclass::text AS name FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid
			WHERE attname = 'org_id' AND relkind = 'r'
				AND relnamespace IN ('public'::regnamespace, 'staging'::regnamespace) ORDER BY 1`,
		);
		const found: Array<unknown> = [];
		for (const { name } of tables.rows) {
			const { rows } = await client.query<{ content: string | null }>(
				`SELECT json_agg(line ORDER BY line::text)::text AS content FROM ${name} AS line WHERE org_id = $1`,
				[orgId],
			);
			found.push([name, rows[0]?.content]);
		}
		return found;
	});
	const people = await env.AUTH_DB.batch(
		[
			`select * from member where "organizationId" = ? order by id`,
			`select * from invitation where "organizationId" = ? order by id`,
			`select * from organization where id = ?`,
			"select * from tenants where org_id = ?",
		].map((sql) => env.AUTH_DB.prepare(sql).bind(orgId)),
	);
	return JSON.stringify([sales, people.map(({ results }) => results)]);
}
