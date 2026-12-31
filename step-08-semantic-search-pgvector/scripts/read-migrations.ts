import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Migration } from "./migrations.ts";

const FOLDER = path.join(import.meta.dirname, "../db/migrations");

export async function readMigrations(): Promise<Array<Migration>> {
	const names = (await readdir(FOLDER)).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name));
	return Promise.all(
		names.map(async (name) => ({ name, sql: await readFile(path.join(FOLDER, name), "utf8") })),
	);
}
