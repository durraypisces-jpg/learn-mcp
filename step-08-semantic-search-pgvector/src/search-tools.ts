import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { answer, failure, READS, UNAVAILABLE } from "./answers.ts";
import type { Embedder } from "./embed.ts";
import type { AskSales } from "./sales-database.ts";
import {
	findProducts,
	policyAnswerSchema,
	productMatchesSchema,
	searchPolicies,
} from "./search.ts";
import type { Question } from "./search.ts";

// Both are errors, and never "not covered": we didn't look, so we don't know.
const NO_SEARCH =
	"The search by meaning is not available right now. Try once more. If it fails again, tell the user that you couldn't search, and don't answer from general knowledge.";
const OTHER_MODEL =
	"The texts of this company must be prepared for the search again. Tell the user that the search is not ready and that Stockroom's support can fix it. Trying again won't help.";

const words = (example: string) =>
	z.string().trim().min(3, "Give a few words to search for.").max(500).describe(example);

export function registerSearchTools(
	server: McpServer,
	fromSales: AskSales,
	embedder: Embedder,
): void {
	// Asked before the database is opened, so no transaction waits for the model.
	async function understand(text: string): Promise<Question | null> {
		try {
			const [embedding] = await embedder.embed([text]);
			const { model, threshold } = embedder;
			return embedding ? { embedding, model, threshold } : null;
		} catch (error) {
			// Only the kind of error, because the text of the question belongs to the customer.
			console.error("The embedding failed:", error instanceof Error ? error.name : "unknown");
			return null;
		}
	}

	server.registerTool(
		"search_sales_policy",
		{
			title: "Search the company's policies",
			description:
				"Find the rules in the company's own policy documents that answer a question, such as whether a discount is allowed, how a return works, or when a customer must pay. Use it for every question about what is allowed or how something is done, also when you think you know the answer. It searches by meaning, so give the user's question in their own words. It returns up to three rules with document, line and similarity. Always name the document and the line in your answer. When abstained is true, say that the policies don't cover the question, and don't guess.",
			inputSchema: z.object({
				question: words(
					"The user's question, in their own words, such as: can I give a first-time customer 15% off?",
				),
			}),
			outputSchema: policyAnswerSchema,
			annotations: READS,
		},
		async ({ question }) => {
			const asked = await understand(question);
			if (!asked) {
				return failure(NO_SEARCH);
			}
			const found = await fromSales(async (db) => searchPolicies(db, asked));
			if (!found) {
				return failure(UNAVAILABLE);
			}
			if (found === "other model") {
				return failure(OTHER_MODEL);
			}
			const rules = found.passages.map(
				({ document, line, rule, similarity }) =>
					`${document}, line ${line} (similarity ${similarity}): ${rule}`,
			);
			return answer([...rules, found.message].join("\n"), found);
		},
	);

	server.registerTool(
		"find_products",
		{
			title: "Find products by description",
			description:
				"Find the company's products by what they are or what they are for, such as something hot to drink. Use it when the user describes a product and doesn't know its name. It searches by meaning in the product descriptions, and returns the closest products first, with category, price and description. Name only products from the answer, and only those that really fit. When abstained is true, say that the company has no such product. For the sales of a product use get_sales_summary.",
			inputSchema: z.object({
				description: words("What the user is looking for, such as: something hot to drink"),
				limit: z.int().min(1).max(10).default(5).describe("The most products to return"),
			}),
			outputSchema: productMatchesSchema,
			annotations: READS,
		},
		async ({ description, limit }) => {
			const asked = await understand(description);
			if (!asked) {
				return failure(NO_SEARCH);
			}
			const found = await fromSales(async (db) => findProducts(db, asked, limit));
			if (!found) {
				return failure(UNAVAILABLE);
			}
			if (found === "other model") {
				return failure(OTHER_MODEL);
			}
			const products = found.products.map(
				({ product, category, price, description: text, similarity }) =>
					`${product} (${category}, ${price} ${found.currency}, similarity ${similarity}): ${text}`,
			);
			return answer([...products, found.message].join("\n"), found);
		},
	);
}
