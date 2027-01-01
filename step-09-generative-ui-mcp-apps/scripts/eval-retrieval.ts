// Asks the 12 fixed questions with the real model: npm run eval:retrieval
// It reads the practice branch step-08-dev with the server's own login, so under
// row-level security, and it changes nothing.
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { withDatabase } from "../src/db.ts";
import { runForTenant } from "../src/tenant.ts";
import { COMPANIES } from "./policy-files.ts";
import { askAll, isRight, isWorse, retrievalSchema, scoreOf } from "./retrieval.ts";
import { workersAiFromHere } from "./workers-ai.ts";

const LOGIN = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

try {
	const { questions, minimum } = retrievalSchema.parse(
		JSON.parse(await readFile("evals/retrieval.json", "utf8")),
	);
	const url = parseEnv(await readFile(".env", "utf8"))[LOGIN];
	if (!url) {
		throw new Error(`Put the server's connection string in .env, on the line ${LOGIN}=`);
	}
	const embedder = await workersAiFromHere();
	const results = await withDatabase(url, async (client) =>
		askAll(questions, embedder, async (company, work) => {
			const orgId = COMPANIES["dev"]?.find(({ policies }) => policies === company)?.orgId;
			if (!orgId) {
				throw new Error(`No company of the practice branch has the policies ${company}`);
			}
			return runForTenant(client, orgId, "read", work);
		}),
	);
	const { model, threshold } = embedder;
	for (const result of results) {
		const { company, question, expected, closest } = result;
		const wanted =
			expected === "abstain" ? "abstain" : `${expected.document}, line ${expected.line}`;
		const rules = closest.map((r) => `${r.document} ${r.line} (${r.similarity.toFixed(3)})`);
		console.log(`\n${isRight(result, threshold) ? "RIGHT" : "WRONG"}  ${company}: ${question}`);
		console.log(`       expected: ${wanted}\n       closest:  ${rules.join(", ")}`);
	}
	const abstentions = questions.filter(({ expected }) => expected === "abstain").length;
	const row = (at: number) => {
		const { found, abstained } = scoreOf(results, at);
		return `found in the top three ${found} of ${questions.length - abstentions}, rightly abstained ${abstained} of ${abstentions}`;
	};
	console.log(`\n${model}, threshold ${threshold}: ${row(threshold)}\n\nOther thresholds:`);
	for (const at of [0.5, 0.52, 0.54, 0.56, 0.58, 0.6, 0.62, 0.64, 0.66, 0.68, 0.7]) {
		console.log(`  ${at.toFixed(2)}: ${row(at)}`);
	}
	if (isWorse(scoreOf(results, threshold), minimum[model])) {
		throw new Error("This is worse than the minimum in evals/retrieval.json.");
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : "The questions could not be asked.");
	process.exit(1);
}
