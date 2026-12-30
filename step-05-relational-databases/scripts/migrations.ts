import type { Client } from "pg";

export interface Migration {
	name: string;
	sql: string;
}

// The runner's own list. The primary key means that no file can be on it twice.
const CREATE_LIST = `
	CREATE TABLE IF NOT EXISTS schema_migrations (
		name text PRIMARY KEY,
		checksum text NOT NULL,
		applied_at timestamptz NOT NULL DEFAULT now()
	)`;

async function checksum(sql: string): Promise<string> {
	// Git may change line endings on Windows, and that isn't an edit.
	const bytes = new TextEncoder().encode(sql.replaceAll("\r\n", "\n"));
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Runs the files that this database hasn't seen, in the order of their numbers,
// and returns their names. Everything happens in one transaction: if one
// statement fails, the database stays as it was.
export async function applyMigrations(
	client: Client,
	migrations: Array<Migration>,
): Promise<Array<string>> {
	const ordered = migrations.toSorted((a, b) => (a.name < b.name ? -1 : 1));
	const applied: Array<string> = [];
	await client.query("BEGIN");
	try {
		// Two runs at the same time would both see an empty list, so the second one waits here.
		await client.query("SELECT pg_advisory_xact_lock(5005)");
		await client.query(CREATE_LIST);
		const { rows } = await client.query<{ name: string; checksum: string }>(
			"SELECT name, checksum FROM schema_migrations",
		);
		const seen = new Map(rows.map((row) => [row.name, row.checksum]));
		for (const { name, sql } of ordered) {
			const sum = await checksum(sql);
			if (seen.has(name)) {
				if (seen.get(name) !== sum) {
					throw new Error(
						`${name} was changed after it ran here. Put it back, and write the change as a new migration.`,
					);
				}
				continue;
			}
			try {
				await client.query(sql);
			} catch (error) {
				throw new Error(`${name} failed, and nothing was changed: ${String(error)}`, {
					cause: error,
				});
			}
			await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
				name,
				sum,
			]);
			applied.push(name);
		}
		await client.query("COMMIT");
		return applied;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
