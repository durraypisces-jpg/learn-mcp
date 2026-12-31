import type { Client } from "pg";

export const CONNECTOR_ROLE = "sales_connector";

// Postgres takes no $1 in ALTER ROLE, so escapeLiteral makes the value safe.
export async function setConnectorPassword(client: Client, password: string): Promise<void> {
	await client.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD ${client.escapeLiteral(password)}`);
}

// Every right that the server's login should have, and no other.
const EXPECTED_RIGHTS = [
	"public.categories SELECT",
	"public.company_settings INSERT",
	"public.company_settings SELECT",
	"public.company_settings UPDATE",
	"public.customers SELECT",
	"public.order_items INSERT",
	"public.order_items SELECT",
	"public.orders INSERT",
	"public.orders SELECT",
	"public.policy_documents INSERT",
	"public.policy_documents SELECT",
	"public.policy_documents UPDATE",
	"public.policy_passages DELETE",
	"public.policy_passages INSERT",
	"public.policy_passages SELECT",
	"public.products SELECT",
	"staging.flat_sales SELECT",
];

// Asks Postgres what the server's login can really do, and returns every
// difference from the plan. An empty list means that all is well.
export async function findRoleProblems(client: Client): Promise<Array<string>> {
	const { rows: roles } = await client.query<Record<string, boolean>>(
		`SELECT rolsuper AS "is a superuser", rolbypassrls AS "skips row-level security",
			rolcreatedb AS "can create databases", rolcreaterole AS "can create roles",
			EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid) AS "gets rights from another role",
			EXISTS (SELECT FROM pg_class WHERE relowner = r.oid) AS "owns a table",
			has_database_privilege(r.oid, current_database(), 'CREATE') AS "can create schemas",
			has_database_privilege(r.oid, current_database(), 'TEMPORARY') AS "can create temporary tables",
			EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
				AND has_schema_privilege(r.oid, oid, 'CREATE')) AS "can create tables"
		FROM pg_roles AS r WHERE rolname = $1`,
		[CONNECTOR_ROLE],
	);
	const [role] = roles;
	if (!role) {
		return [`The role ${CONNECTOR_ROLE} doesn't exist. Run the migrations first.`];
	}
	const { rows: rights } = await client.query<{ right: string }>(
		`SELECT n.nspname || '.' || c.relname || ' ' || p.name AS right
		FROM pg_class AS c
		JOIN pg_namespace AS n ON n.oid = c.relnamespace
		CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p (name)
		WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname IN ('public', 'staging')
			AND has_table_privilege($1, c.oid, p.name)`,
		[CONNECTOR_ROLE],
	);
	const actual = rights.map((row) => row.right);
	return [
		...Object.entries(role).flatMap(([problem, isTrue]) => (isTrue ? [`It ${problem}.`] : [])),
		...actual.flatMap((right) => (EXPECTED_RIGHTS.includes(right) ? [] : [`Too much: ${right}`])),
		...EXPECTED_RIGHTS.flatMap((right) => (actual.includes(right) ? [] : [`Missing: ${right}`])),
	];
}
