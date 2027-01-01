import { z } from "zod";
import type { Embedder } from "../src/embed.ts";
import { searchPolicies } from "../src/search.ts";
import type { TenantDb } from "../src/tenant.ts";

const scoreSchema = z.object({ found: z.int(), abstained: z.int() });
export type Score = z.infer<typeof scoreSchema>;

// The fixed questions, each with the right result.
const questionsSchema = z
	.array(
		z.object({
			company: z.enum(["small-shop", "retailer"]),
			question: z.string().min(1),
			expected: z.union([
				z.literal("abstain"),
				z.object({ document: z.string(), line: z.int().positive() }),
			]),
		}),
	)
	.length(12);

// evals/retrieval.json. For each model it also holds the lowest score that is still
// accepted, so a change that makes the search worse fails, and nobody has to notice it.
export const retrievalSchema = z.object({
	minimum: z.record(z.string(), scoreSchema),
	questions: questionsSchema,
});

export type FixedQuestion = z.infer<typeof questionsSchema>[number];
type Rule = { document: string; line: number; similarity: number };

export interface Result extends FixedQuestion {
	// The three closest rules, also those below the threshold.
	closest: Array<Rule>;
}

// Asks the same search as the tool does, but keeps the rules below the threshold
// too. So one run is enough to compare many thresholds.
export async function askAll(
	questions: Array<FixedQuestion>,
	embedder: Embedder,
	forCompany: (
		company: FixedQuestion["company"],
		work: (db: TenantDb) => ReturnType<typeof searchPolicies>,
	) => ReturnType<typeof searchPolicies>,
): Promise<Array<Result>> {
	const embeddings = await embedder.embed(questions.map(({ question }) => question));
	const results: Array<Result> = [];
	for (const [index, question] of questions.entries()) {
		const embedding = embeddings[index] ?? [];
		const found = await forCompany(question.company, async (db) =>
			searchPolicies(db, { embedding, model: embedder.model, threshold: -1 }),
		);
		if (found === "other model" || found.passages.length === 0) {
			throw new Error(`The rules of ${question.company} are not ready for ${embedder.model}`);
		}
		results.push({ ...question, closest: found.passages });
	}
	return results;
}

export function isRight({ expected, closest }: Result, threshold: number): boolean {
	const shown = closest.filter(({ similarity }) => similarity >= threshold);
	return expected === "abstain"
		? shown.length === 0
		: shown.some(({ document, line }) => document === expected.document && line === expected.line);
}

// "found" counts the questions whose rule is in the top three, and "abstained"
// the questions without a rule for which the search rightly gave nothing.
export function scoreOf(results: Array<Result>, threshold: number): Score {
	const right = results.filter((result) => isRight(result, threshold));
	const abstained = right.filter(({ expected }) => expected === "abstain").length;
	return { found: right.length - abstained, abstained };
}

export function isWorse(score: Score, minimum: Score | undefined): boolean {
	return !minimum || score.found < minimum.found || score.abstained < minimum.abstained;
}
