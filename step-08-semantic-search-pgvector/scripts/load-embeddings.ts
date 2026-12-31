import type { Client } from "pg";
import type { Embedder } from "../src/embed.ts";
import { embedPassages, replaceDocument } from "../src/policies.ts";
import { runForTenant } from "../src/tenant.ts";
import type { PolicyFile } from "./policy-files.ts";

// Saves all policies of one company, or none of them.
export async function loadPolicies(
	client: Client,
	embedder: Embedder,
	orgId: string,
	files: Array<PolicyFile>,
): Promise<number> {
	const documents = await Promise.all(
		files.map(async ({ title, passages }) => ({
			title,
			passages: await embedPassages(embedder, passages),
		})),
	);
	await runForTenant(client, orgId, "write", async (db) => {
		for (const { title, passages } of documents) {
			await replaceDocument(db, title, passages, embedder.model);
		}
	});
	return documents.reduce((sum, { passages }) => sum + passages.length, 0);
}

// Gives every product with a description its embedding, one company at a time.
export async function embedProducts(
	client: Client,
	embedder: Embedder,
	orgId: string,
): Promise<number> {
	const products = await runForTenant(client, orgId, "read", async (db) =>
		db.rows(
			`SELECT product_id AS id, description FROM products
			WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id`,
		),
	);
	const embeddings = await embedder.embed(products.map(({ description }) => String(description)));
	const lines = products.map((product, index) => ({ ...product, embedding: embeddings[index] }));
	await runForTenant(client, orgId, "write", async (db) =>
		// If somebody changed a description in the meantime, its row is left alone.
		db.rows(
			`UPDATE products AS p SET description_embedding = new.embedding::text::vector, description_model = $2
			FROM jsonb_to_recordset($3::jsonb) AS new (id int, description text, embedding jsonb)
			WHERE p.org_id = $1 AND p.product_id = new.id AND p.description = new.description`,
			[embedder.model, JSON.stringify(lines)],
		),
	);
	return products.length;
}
