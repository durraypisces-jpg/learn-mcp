import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { applyMigrations } from "../scripts/migrations.ts";
import { withDatabase } from "../src/db.ts";

// Every test here runs in the Workers runtime, against a real Postgres.

describe("the connection", () => {
	it("reaches the tests' own database, never Neon", async () => {
		expect(new URL(env.ADMIN_DATABASE_URL).hostname).toBe("127.0.0.1");
		const rows = await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			const result = await client.query<{ answer: number }>("SELECT $1::int + 1 AS answer", [41]);
			return result.rows;
		});
		expect(rows).toEqual([{ answer: 42 }]);
	});

	it("is closed after the work, also when the work fails", async () => {
		let end;
		await expect(
			withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
				end = vi.spyOn(client, "end");
				await client.query("SELECT * FROM no_such_table");
			}),
		).rejects.toThrow("no_such_table");
		expect(end).toHaveBeenCalledOnce();
	});

	it("logs a dropped connection instead of crashing", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			client.emit("error", new Error("dropped"));
		});
		expect(log).toHaveBeenCalledWith("Database connection lost:", "dropped");
	});

	it("logs nothing when it closes the connection itself", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		log.mockClear();
		const client = await withDatabase(env.ADMIN_DATABASE_URL, async (open) => open);
		client.emit("error", new Error("This socket has been closed."));
		expect(log).not.toHaveBeenCalled();
	});
});

describe("migrations", () => {
	const first = {
		name: "9001_first.sql",
		sql: "CREATE SCHEMA first; CREATE TABLE first.first_table (id int PRIMARY KEY)",
	};
	const second = {
		name: "9002_second.sql",
		sql: "ALTER TABLE first.first_table ADD COLUMN note text",
	};

	it("run in the order of their numbers, and only once", async () => {
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			expect(await applyMigrations(client, [second, first])).toEqual([first.name, second.name]);
			expect(await applyMigrations(client, [second, first])).toEqual([]);
		});
	});

	it("change nothing at all when one statement fails", async () => {
		const good = { name: "9003_good.sql", sql: "CREATE TABLE half_done (id int)" };
		const bad = { name: "9004_bad.sql", sql: "CREATE TABLE oops (id no_such_type)" };
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await expect(applyMigrations(client, [good, bad])).rejects.toThrow(
				"9004_bad.sql failed, and nothing was changed",
			);
			const { rows } = await client.query("SELECT to_regclass('half_done') AS found");
			expect(rows).toEqual([{ found: null }]);
		});
	});

	it("refuse a file that was edited after it ran", async () => {
		const original = {
			name: "9005_original.sql",
			sql: "CREATE SCHEMA original; CREATE TABLE original.original (id int)",
		};
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await applyMigrations(client, [original]);
			const windows = { ...original, sql: original.sql.replace(" (", "\r\n(") };
			await expect(applyMigrations(client, [windows])).rejects.toThrow("was changed after it ran");
		});
	});
});
