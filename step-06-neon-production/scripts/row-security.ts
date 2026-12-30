import type { Client } from "pg";
import { CONNECTOR_ROLE } from "./connector-role.ts";

const RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

// The runner's list of migrations. It holds no company's data, and the server can't read it.
const WITHOUT_COMPANY = "schema_migrations";

// Every row of these queries is one hole in the wall between the companies.
const HOLES = `
	WITH ours AS (
		SELECT c.oid, c.oid::regclass::text AS name, c.relkind, c.relowner, c.reloptions,
			c.relrowsecurity, c.relforcerowsecurity,
			(SELECT attnum FROM pg_attribute WHERE attrelid = c.oid AND attname = 'org_id') AS org_column
		FROM pg_class AS c
		WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
			AND c.relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'staging'))
	), tables AS (
		SELECT * FROM ours WHERE relkind IN ('r', 'p', 'f') AND name <> '${WITHOUT_COMPANY}'
	)
	SELECT name || ' has no org_id column' AS hole FROM tables WHERE org_column IS NULL
	UNION ALL
	SELECT name || ' has row-level security switched off' FROM tables WHERE NOT relrowsecurity
	UNION ALL
	SELECT name || ' does not force row-level security on its owner' FROM tables WHERE NOT relforcerowsecurity
	UNION ALL
	-- Several policies on one table are joined with OR, so a second one can open a hole.
	SELECT name || ' has ' || count(p.oid) || ' policies, and not exactly one'
	FROM tables LEFT JOIN pg_policy AS p ON p.polrelid = tables.oid
	GROUP BY name HAVING count(p.oid) <> 1
	UNION ALL
	SELECT name || ': the policy ' || p.polname || ' is not our rule for every role and command'
	FROM tables JOIN pg_policy AS p ON p.polrelid = tables.oid
	WHERE p.polcmd <> '*' OR NOT p.polpermissive OR p.polroles <> '{0}'
		OR pg_get_expr(p.polqual, p.polrelid) IS DISTINCT FROM $2
		OR pg_get_expr(p.polwithcheck, p.polrelid) IS DISTINCT FROM $2
	UNION ALL
	-- Without the company in it, "this key exists already" would tell a company about another one.
	SELECT name || ': the key ' || k.conname || ' does not have the company in it'
	FROM tables JOIN pg_constraint AS k ON k.conrelid = tables.oid
	WHERE k.contype IN ('p', 'u', 'f') AND NOT tables.org_column = ANY (k.conkey)
	UNION ALL
	SELECT name || ': the unique index ' || i.indexrelid::regclass || ' does not have the company in it'
	FROM tables JOIN pg_index AS i ON i.indrelid = tables.oid
	WHERE i.indisunique AND NOT tables.org_column = ANY (i.indkey::int2[])
	UNION ALL
	SELECT name || ' can be emptied with TRUNCATE by its owner'
	FROM tables WHERE has_table_privilege(relowner, oid, 'TRUNCATE')
	UNION ALL
	-- A view normally reads with the rights of its owner, and so past the rules.
	SELECT name || ' is a view that reads with the rights of its owner'
	FROM ours WHERE has_table_privilege($1, oid, 'SELECT') AND (relkind = 'm'
		OR (relkind = 'v' AND NOT coalesce(reloptions && ARRAY['security_invoker=true', 'security_invoker=on'], false)))
	UNION ALL
	SELECT p.oid::regprocedure || ' is a function that runs with the rights of its owner'
	FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
	WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
		AND has_function_privilege($1, p.oid, 'EXECUTE')
	ORDER BY 1`;

// Asks Postgres itself, so a table that somebody adds later is checked as well.
export async function findHoles(client: Client): Promise<Array<string>> {
	const { rows } = await client.query<{ hole: string }>(HOLES, [CONNECTOR_ROLE, RULE]);
	return rows.map(({ hole }) => hole);
}
