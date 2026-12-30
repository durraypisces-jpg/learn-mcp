import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { withDatabase } from "../src/db.ts";
import { applyMigrations } from "../scripts/migrations.ts";
import { readMigrations } from "../scripts/read-migrations.ts";

// A real, empty Postgres on this computer. It exists only while the tests run,
// so they can add, change and delete anything and never touch Neon.
export default async function startPostgres(): Promise<() => Promise<void>> {
	const url = process.env["TEST_DATABASE_URL"];
	if (!url) {
		throw new Error("vitest.config.ts must set TEST_DATABASE_URL");
	}
	const { port, username, password } = new URL(url);
	const databaseDir = await mkdtemp(path.join(tmpdir(), "learn-mcp-step-05-"));
	const postgres = new EmbeddedPostgres({
		databaseDir,
		port: Number(port),
		user: username,
		password,
		// We delete the folder ourselves, because Windows needs a moment before it lets go of it.
		persistent: true,
		initdbFlags: ["--encoding=UTF8", "--locale=C"],
		onLog: () => {},
	});
	await postgres.initialise();
	await postgres.start();
	await withDatabase(url, async (client) => applyMigrations(client, await readMigrations()));
	return async () => {
		await postgres.stop();
		await rm(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	};
}
