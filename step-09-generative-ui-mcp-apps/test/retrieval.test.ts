import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import file from "../evals/retrieval.json" with { type: "json" };
import { loadPolicies } from "../scripts/load-embeddings.ts";
import { askAll, isRight, isWorse, retrievalSchema, scoreOf } from "../scripts/retrieval.ts";
import { withDatabase } from "../src/db.ts";
import { embedderOf } from "../src/embed.ts";
import { runForTenant } from "../src/tenant.ts";

// The 12 fixed questions with the real policies and the test embedder. It knows only
// words, so this can't say how good the real model is: npm run eval:retrieval does.
// It fails when a change to the search, the rules or the questions loses an answer.
const { questions, minimum } = retrievalSchema.parse(file);
const embedder = embedderOf(env);

it("names a rule that really exists for every question", () => {
	for (const { company, expected } of questions) {
		if (expected !== "abstain") {
			const document = env.TEST_POLICIES[company].find(({ title }) => title === expected.document);
			expect(document?.passages.map(({ line }) => line)).toContain(expected.line);
		}
	}
});

it("finds no fewer answers than the minimum, and abstains no less often", async () => {
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		for (const company of ["small-shop", "retailer"] as const) {
			await loadPolicies(client, embedder, `org_eval_${company}`, env.TEST_POLICIES[company]);
		}
	});
	const results = await withDatabase(env.HYPERDRIVE.connectionString, async (client) =>
		askAll(questions, embedder, async (company, work) =>
			runForTenant(client, `org_eval_${company}`, "read", work),
		),
	);
	const score = scoreOf(results, embedder.threshold);
	const wrong = results.filter((result) => !isRight(result, embedder.threshold));
	expect(isWorse(score, minimum[embedder.model]), JSON.stringify({ score, wrong }, null, 1)).toBe(
		false,
	);
});

it("notices when one of the two numbers drops, or when a model has no minimum", () => {
	const least = { found: 8, abstained: 2 };
	expect(isWorse(least, least)).toBe(false);
	expect(isWorse({ found: 7, abstained: 2 }, least)).toBe(true);
	expect(isWorse({ found: 10, abstained: 1 }, least)).toBe(true);
	expect(isWorse(least, undefined)).toBe(true);
});
