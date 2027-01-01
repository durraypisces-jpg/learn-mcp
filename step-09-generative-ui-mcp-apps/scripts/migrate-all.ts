// Brings every live sales database up to date, and then checks its rules:
// npm run db:migrate:all
// When one database fails, the others still get their turn, and the command
// ends with an error. Run it again after the repair: finished work is skipped.
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { findRoleProblems } from "./connector-role.ts";
import { LIVE_DATABASES } from "./databases.ts";
import { applyMigrations } from "./migrations.ts";
import { readMigrations } from "./read-migrations.ts";
import { findHoles } from "./row-security.ts";

const migrations = await readMigrations();

async function bringUpToDate(file: string): Promise<string> {
	return withDatabase(await readConnectionString(file), async (client) => {
		const applied = await applyMigrations(client, migrations);
		const problems = [...(await findRoleProblems(client)), ...(await findHoles(client))];
		if (problems.length > 0) {
			throw new Error(["It is not as planned:", ...problems].join("\n"));
		}
		return applied.length > 0 ? `applied ${applied.join(", ")}` : "nothing new to apply";
	});
}

const results = await Promise.allSettled(
	LIVE_DATABASES.map(async ({ file }) => bringUpToDate(file)),
);
for (const [index, { binding }] of LIVE_DATABASES.entries()) {
	const result = results[index];
	if (result?.status === "fulfilled") {
		console.log(`${binding}: ${result.value}, and all rules are in place.`);
	} else {
		const reason: unknown = result?.reason;
		console.error(`${binding} FAILED: ${reason instanceof Error ? reason.message : "unknown"}`);
		process.exitCode = 1;
	}
}
