// Compares search by meaning with search by words: npm run eval:words
// Once for the 12 fixed questions, and once for three questions with a product code.
// Our products have no codes, so this script makes some up and saves nothing.
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import type { Client } from "pg";
import { withDatabase } from "../src/db.ts";
import type { Embedder } from "../src/embed.ts";
import { runForTenant } from "../src/tenant.ts";
import { COMPANIES } from "./policy-files.ts";
import { retrievalSchema } from "./retrieval.ts";
import { workersAiFromHere } from "./workers-ai.ts";

const LOGIN = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
type Text = { name: string; text: string };

const companyOf = (policies: string) =>
	COMPANIES["dev"]?.find((company) => company.policies === policies)?.orgId ?? "";

// Which three texts fit best, once by meaning and once by the words they share.
// The words are "simple": in lower case, but with no knowledge of grammar.
async function bothWays(client: Client, embedder: Embedder, texts: Array<Text>, question: string) {
	const embeddings = await embedder.embed([question, ...texts.map(({ text }) => text)]);
	const [asked = [], ...known] = embeddings.map((numbers) => JSON.stringify(numbers));
	const { rows } = await client.query<{ name: string; meaning: number; words: number }>(
		`SELECT name, round((1 - (embedding::vector <=> $1::vector))::numeric, 3)::float8 AS meaning,
			ts_rank(to_tsvector('simple', text),
				replace(plainto_tsquery('simple', $2)::text, '&', '|')::tsquery)::float8 AS words
		FROM unnest($3::text[], $4::text[], $5::text[]) AS t (name, text, embedding)`,
		[asked, question, texts.map(({ name }) => name), texts.map(({ text }) => text), known],
	);
	const best = (by: "meaning" | "words") =>
		rows
			.filter((row) => row[by] > 0)
			.toSorted((a, b) => b[by] - a[by])
			.slice(0, 3);
	return { meaning: best("meaning"), words: best("words") };
}

try {
	const url = parseEnv(await readFile(".env", "utf8"))[LOGIN];
	if (!url) {
		throw new Error(`Put the server's connection string in .env, on the line ${LOGIN}=`);
	}
	const { questions } = retrievalSchema.parse(
		JSON.parse(await readFile("evals/retrieval.json", "utf8")),
	);
	const embedder = await workersAiFromHere();
	await withDatabase(url, async (client) => {
		const read = async (company: string, sql: string): Promise<Array<Text>> => {
			const rows = await runForTenant(client, companyOf(company), "read", async (db) =>
				db.rows(sql),
			);
			return rows.map(({ name, text }) => ({ name: String(name), text: String(text) }));
		};
		const found = { meaning: 0, words: 0 };
		const answerable = questions.filter(({ expected }) => expected !== "abstain");
		for (const { company, question, expected } of answerable) {
			const rules = await read(
				company,
				`SELECT d.title || ', line ' || p.line AS name, regexp_replace(p.content, '^[0-9]+[.] ', '') AS text
				FROM policy_passages AS p JOIN policy_documents AS d USING (org_id, document_id)
				WHERE p.org_id = $1`,
			);
			const wanted = expected === "abstain" ? "" : `${expected.document}, line ${expected.line}`;
			const { meaning, words } = await bothWays(client, embedder, rules, question);
			found.meaning += meaning.some(({ name }) => name === wanted) ? 1 : 0;
			found.words += words.some(({ name }) => name === wanted) ? 1 : 0;
		}
		console.log(`Rule in the top three, of ${answerable.length} questions:`, found);

		const products = await read(
			"small-shop",
			"SELECT name, description AS text FROM products WHERE org_id = $1 ORDER BY product_id",
		);
		// PRD-101, PRD-102 and so on: codes that differ in one digit, as real ones do.
		const withCodes = products.map(({ name, text }, index) => ({
			name: `PRD-${101 + index} ${name}`,
			text: `PRD-${101 + index} ${name}. ${text}`,
		}));
		for (const code of ["PRD-103", "PRD-108", "PRD-112"]) {
			const question = `What does ${code} cost?`;
			const { meaning, words } = await bothWays(client, embedder, withCodes, question);
			console.log(`\n${question}`);
			console.log("  by meaning:", meaning.map((r) => `${r.name} (${r.meaning})`).join(", "));
			console.log("  by words:  ", words.map(({ name }) => name).join(", ") || "nothing");
		}
	});
} catch (error) {
	console.error(error instanceof Error ? error.message : "The comparison failed.");
	process.exit(1);
}
