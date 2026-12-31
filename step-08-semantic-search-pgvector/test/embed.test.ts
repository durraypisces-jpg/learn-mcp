import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it, vi } from "vite-plus/test";
import { copyDemo } from "../scripts/copy-demo.ts";
import { embedProducts, loadPolicies } from "../scripts/load-embeddings.ts";
import { withDatabase } from "../src/db.ts";
import { DIMENSIONS, embedderOf, MODEL, workersAi } from "../src/embed.ts";
import type { Embedder } from "../src/embed.ts";
import { meaningOf, splitIntoPassages } from "../src/passages.ts";

const numbers = (length = DIMENSIONS) => Array.from({ length }, () => 0.5);
const embedder = embedderOf(env);

describe("the real model", () => {
	it("is asked for all texts at once, and gives one embedding for each", async () => {
		const ask = vi.fn(async () => ({ data: [numbers(), numbers()] }));
		const real = workersAi(ask);
		expect(real.model).toBe(MODEL);
		expect(await real.embed(["one", "two"])).toHaveLength(2);
		expect(ask).toHaveBeenCalledExactlyOnceWith({ text: ["one", "two"] });
	});

	it.each([
		["an embedding is too short", { data: [numbers(), numbers(768)] }],
		["one embedding is missing", { data: [numbers()] }],
		["a number is missing", { data: [numbers(), [...numbers(DIMENSIONS - 1), null]] }],
		["the answer looks different", { response: [numbers(), numbers()] }],
		["there is no answer", undefined],
	])("fails loudly when %s", async (_problem, answer) => {
		await expect(workersAi(async () => answer).embed(["one", "two"])).rejects.toThrow(
			"didn't give 1024 numbers for each text",
		);
	});

	it("is not asked when there is nothing to embed", async () => {
		const ask = vi.fn(async () => ({ data: [] }));
		expect(await workersAi(ask).embed([])).toEqual([]);
		expect(ask).not.toHaveBeenCalled();
	});

	it("is the one that the live server uses", () => {
		expect(embedderOf({ AI: env.AI, EMBEDDER: "workers-ai" }).model).toBe(MODEL);
	});
});

describe("the stand-in for the tests", () => {
	it("is used here, and always gives the same 1,024 numbers", async () => {
		expect(embedder.model).toBe("test-words-v1");
		const [one, two] = await embedder.embed(["A refund is paid", "A refund is paid"]);
		expect(one).toHaveLength(DIMENSIONS);
		expect(one).toEqual(two);
	});

	it("gives a text without any known word a direction too", async () => {
		const [empty] = await embedder.embed(["?!"]);
		expect(empty?.some((number) => number !== 0)).toBe(true);
	});
});

describe("splitting a document", () => {
	it("makes one passage for each rule, and keeps the line of the document", () => {
		expect(splitIntoPassages("1. First rule.\r\n\r\n  2. Second rule.  \n")).toEqual([
			{ line: 1, content: "1. First rule." },
			{ line: 3, content: "2. Second rule." },
		]);
	});

	it("gives the model the rule without its number, but leaves other numbers alone", () => {
		expect(meaningOf({ line: 1, content: "12. Rs 50,000 is the limit." })).toBe(
			"Rs 50,000 is the limit.",
		);
		expect(meaningOf({ line: 1, content: "5% is the limit." })).toBe("5% is the limit.");
	});
});

const ORG = "org_embed";
const rules = (...contents: Array<string>) => [
	{ title: "Returns policy", passages: splitIntoPassages(contents.join("\n")) },
];

async function stored(client: Client, orgId = ORG): Promise<Array<object>> {
	const { rows } = await client.query<{ title: string; line: number; content: string }>(
		`SELECT d.title, p.line, p.content, p.embedding_model AS model
		FROM policy_passages AS p JOIN policy_documents AS d USING (org_id, document_id)
		WHERE org_id = $1 ORDER BY line`,
		[orgId],
	);
	return rows;
}

const row = (line: number, content: string) => ({
	title: "Returns policy",
	line,
	content,
	model: "test-words-v1",
});

describe("loading the policies", () => {
	it("replaces the whole old version, and no other company's", async () => {
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await loadPolicies(client, embedder, "org_embed_other", rules("Theirs"));
			await loadPolicies(client, embedder, ORG, rules("Old one", "Old two", "Old three"));
			expect(await loadPolicies(client, embedder, ORG, rules("New one", "New two"))).toBe(2);
			expect(await stored(client)).toEqual([row(1, "New one"), row(2, "New two")]);
			expect(await stored(client, "org_embed_other")).toEqual([row(1, "Theirs")]);
		});
	});

	// The learner's rule: never a mixture, and the old version stays until the new one is complete.
	it.each<[string, Embedder]>([
		[
			"the model doesn't answer",
			{
				model: "broken",
				threshold: 0.5,
				embed: async () => {
					throw new Error("no answer");
				},
			},
		],
		[
			"the database refuses the second rule",
			{ model: "broken", threshold: 0.5, embed: async () => [numbers(), numbers(3)] },
		],
	])("keeps the complete old version when %s", async (_problem, broken) => {
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
			await loadPolicies(client, embedder, ORG, rules("10% is the limit", "Old two"));
			await expect(
				loadPolicies(client, broken, ORG, rules("5% is the limit", "New two")),
			).rejects.toThrow();
			expect(await stored(client)).toEqual([row(1, "10% is the limit"), row(2, "Old two")]);
		});
	});
});

it("gives every sample product an embedding, only in the chosen company", async () => {
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await copyDemo(client, "org_embed_products");
		await copyDemo(client, "org_embed_neighbour");
		expect(await embedProducts(client, embedder, "org_embed_products")).toBe(15);
		const { rows } = await client.query<{ org_id: string; embedded: number }>(
			`SELECT org_id, count(description_embedding)::int AS embedded FROM products
			WHERE org_id LIKE 'org_embed%' GROUP BY 1 ORDER BY 1`,
		);
		expect(rows).toEqual([
			{ org_id: "org_embed_neighbour", embedded: 0 },
			{ org_id: "org_embed_products", embedded: 15 },
		]);
	});
});
