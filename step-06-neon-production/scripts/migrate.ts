// Brings a Neon branch up to date: npm run db:migrate
// It signs in as the owner, with DATABASE_URL from .env.owner-dev (the branch
// step-06-dev). The server never reads that file, so it never has these rights.
// For another branch, put its string in a file that Git ignores and name the
// file: npm run db:migrate -- .env.owner-live
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { applyMigrations } from "./migrations.ts";
import { readMigrations } from "./read-migrations.ts";

try {
	const url = await readConnectionString(process.argv[2] ?? ".env.owner-dev");
	const applied = await withDatabase(url, async (client) =>
		applyMigrations(client, await readMigrations()),
	);
	console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Nothing new to apply.");
} catch (error) {
	console.error(error instanceof Error ? error.message : "The migration failed.");
	process.exit(1);
}
