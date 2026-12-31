import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { withDatabase } from "../src/db.ts";
import { setConnectorPassword } from "../scripts/connector-role.ts";
import { applyMigrations } from "../scripts/migrations.ts";
import { readMigrations } from "../scripts/read-migrations.ts";
import { TABLE_OWNER } from "./owner.ts";

// A real, empty Postgres on this computer. It exists only while the tests run,
// so they can add, change and delete anything and never touch Neon.
async function startServer(name: string): Promise<() => Promise<void>> {
	const url = process.env[name];
	if (!url) {
		throw new Error(`vitest.config.ts must set ${name}`);
	}
	const { port, username, password } = new URL(url);
	const databaseDir = await mkdtemp(path.join(tmpdir(), "learn-mcp-step-07-"));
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
	const owner = new URL(url);
	owner.username = TABLE_OWNER;
	await withDatabase(url, async (client) => {
		// The first login skips every rule. The tables get another owner, one that has
		// to obey row-level security, so the tests can see that FORCE works.
		await client.query(`CREATE ROLE ${TABLE_OWNER} LOGIN CREATEROLE PASSWORD '${password}'`);
		await client.query(`ALTER DATABASE postgres OWNER TO ${TABLE_OWNER}`);
		await withDatabase(owner.href, async (tables) =>
			applyMigrations(tables, await readMigrations()),
		);
		// The migration gives the server's login no password, so the tests set one of their own.
		await setConnectorPassword(client, password);
	});
	return async () => {
		await postgres.stop();
		await rm(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	};
}

// One for the shared database, and one for the large retailer's own.
export default async function startPostgres(): Promise<() => Promise<void>> {
	const stops = await Promise.all(
		["TEST_DATABASE_URL", "TEST_RETAILER_DATABASE_URL"].map(startServer),
	);
	return async () => {
		await Promise.all(stops.map(async (stop) => stop()));
	};
}
