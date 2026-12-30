// Brings a Neon branch up to date: npm run db:migrate
// It uses DATABASE_URL from .dev.vars, which should be the step-05-dev branch.
// For another branch, put its string in a file that Git ignores and name the
// file: npm run db:migrate -- .dev.vars.step-05
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { applyMigrations } from "./migrations.ts";
import { readMigrations } from "./read-migrations.ts";

try {
	const url = await readConnectionString(process.argv[2] ?? ".dev.vars");
	const applied = await withDatabase(url, async (client) =>
		applyMigrations(client, await readMigrations()),
	);
	console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Nothing new to apply.");
} catch (error) {
	console.error(error instanceof Error ? error.message : "The migration failed.");
	process.exit(1);
}
