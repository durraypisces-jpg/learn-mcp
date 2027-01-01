// Shows how Postgres finds the closest rules: npm run db:explain
// It asks the practice branch step-08-dev with the server's own login, and only reads.
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { withDatabase } from "../src/db.ts";
import { DIMENSIONS, MODEL, THRESHOLD } from "../src/embed.ts";
import { searchPolicies } from "../src/search.ts";
import { runForTenant } from "../src/tenant.ts";
import { DEMO_COMPANY } from "./copy-demo.ts";

const LOGIN = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

try {
	const url = parseEnv(await readFile(".env", "utf8"))[LOGIN];
	if (!url) {
		throw new Error(`Put the server's connection string in .env, on the line ${LOGIN}=`);
	}
	// Any direction will do, because we want to see the way and not the answer.
	const embedding = Array.from({ length: DIMENSIONS }, (_, place) => (place === 0 ? 1 : 0.01));
	await withDatabase(url, async (client) =>
		runForTenant(client, DEMO_COMPANY, "read", async (db) =>
			// The real search runs, and this looks at its query on the way.
			searchPolicies(
				{
					rows: async (sql, values) => {
						if (sql.includes("<=>")) {
							const plan = await db.rows(`EXPLAIN (ANALYZE, COSTS OFF) ${sql}`, values);
							const lines = plan.map((row) => String(row["QUERY PLAN"]));
							// The question's 1,024 numbers would fill the screen.
							console.log(lines.join("\n").replaceAll(/'\[[^\]]*\]'/g, "'[question]'"));
						}
						return db.rows(sql, values);
					},
				},
				{ embedding, model: MODEL, threshold: THRESHOLD },
			),
		),
	);
} catch (error) {
	console.error(error instanceof Error ? error.message : "The plan could not be read.");
	process.exit(1);
}
