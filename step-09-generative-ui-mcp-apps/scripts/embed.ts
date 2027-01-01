// Turns the sample policies and the product descriptions into embeddings and saves
// them: npm run embed (the practice branch), or npm run embed -- live, or -- retailer
// It can run again at any time: the new embeddings replace the old ones.
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { embedProducts, loadPolicies } from "./load-embeddings.ts";
import { COMPANIES, readPolicies } from "./policy-files.ts";
import { workersAiFromHere } from "./workers-ai.ts";

try {
	const target = process.argv[2] ?? "dev";
	const companies = COMPANIES[target];
	if (!companies) {
		throw new Error(`Choose one of: ${Object.keys(COMPANIES).join(", ")}`);
	}
	const embedder = await workersAiFromHere();
	await withDatabase(await readConnectionString(`.env.owner-${target}`), async (client) => {
		for (const { orgId, policies } of companies) {
			const rules = await loadPolicies(client, embedder, orgId, await readPolicies(policies));
			const products = await embedProducts(client, embedder, orgId);
			console.log(`${orgId}: ${rules} rules (${policies}) and ${products} products.`);
		}
	});
} catch (error) {
	console.error(error instanceof Error ? error.message : "The embeddings were not saved.");
	process.exit(1);
}
