import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { expect, it } from "vite-plus/test";
import { DEMO_COMPANY, copyDemo } from "../scripts/copy-demo.ts";
import { withDatabase } from "../src/db.ts";
import { setTenant } from "../src/tenant.ts";

// The tables behind the search by meaning. The rules between the companies are
// tested in data-matrix.test.ts, together with those of all other tables.

async function tryOut<T>(work: (client: Client) => Promise<T>): Promise<T> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await client.query("BEGIN");
		try {
			await setTenant(client, DEMO_COMPANY);
			return await work(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

// An embedding that points mostly in one direction, so that the test knows which are near.
function pointing(direction: number, length = 1024): string {
	return JSON.stringify(Array.from({ length }, (_, place) => (place === direction ? 1 : 0.01)));
}

async function addRule(client: Client, line: number, embedding: string): Promise<void> {
	await client.query(
		`INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
		VALUES ($1, 1, $2, 'Rule ' || $2::int, $3, 'only-for-this-test')`,
		[DEMO_COMPANY, line, embedding],
	);
}

async function addDocument(client: Client): Promise<void> {
	await client.query(
		"INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 1, 'Returns')",
		[DEMO_COMPANY],
	);
}

async function withoutDescription(client: Client, orgId: string): Promise<Array<object>> {
	const { rows } = await client.query<{ name: string }>(
		"SELECT name FROM products WHERE org_id = $1 AND description IS NULL",
		[orgId],
	);
	return rows;
}

it("finds the rule that points in the same direction as the question", async () => {
	const lines = await tryOut(async (client) => {
		await addDocument(client);
		await addRule(client, 1, pointing(1));
		await addRule(client, 2, pointing(2));
		await addRule(client, 3, pointing(3));
		const { rows } = await client.query<{ line: number }>(
			"SELECT line FROM policy_passages WHERE org_id = $1 ORDER BY embedding <=> $2 LIMIT 1",
			[DEMO_COMPANY, pointing(2)],
		);
		return rows;
	});
	expect(lines).toEqual([{ line: 2 }]);
});

it("refuses an embedding of another length, so one of another model", async () => {
	await expect(
		tryOut(async (client) => {
			await addDocument(client);
			await addRule(client, 1, pointing(1, 768));
		}),
	).rejects.toThrow("expected 1024 dimensions, not 768");
});

it("removes the rules together with their document", async () => {
	const left = await tryOut(async (client) => {
		await addDocument(client);
		await addRule(client, 1, pointing(1));
		await client.query("DELETE FROM policy_documents WHERE org_id = $1", [DEMO_COMPANY]);
		return (await client.query("SELECT 1 FROM policy_passages WHERE org_id = $1", [DEMO_COMPANY]))
			.rowCount;
	});
	expect(left).toBe(0);
});

it("has a description for every sample product, and gives a copy the same ones", async () => {
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, "org_descriptions");
		expect(await withoutDescription(client, DEMO_COMPANY)).toEqual([]);
		expect(await withoutDescription(client, "org_descriptions")).toEqual([]);
	});
});

it("refuses an embedding for a product without saying which model made it", async () => {
	await expect(
		tryOut(async (client) =>
			client.query("UPDATE products SET description_embedding = $2 WHERE org_id = $1", [
				DEMO_COMPANY,
				pointing(1),
			]),
		),
	).rejects.toThrow("products_embedding_is_complete");
});
