import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { adminsOnly, answer, failure } from "./answers.ts";
import type { Embedder } from "./embed.ts";
import {
	embedPassages,
	MAX_POLICY_LENGTH,
	MAX_RULE_LENGTH,
	MAX_RULES,
	readPolicy,
	replaceDocument,
} from "./policies.ts";
import type { AskSales } from "./sales-database.ts";
import type { Caller } from "./tenant-context.ts";

const NOT_SAVED =
	"Nothing was saved. If the company has an older version of this document, it is still in use.";

const savedPolicySchema = z.object({
	document: z.string(),
	rules: z.number().describe("How many rules the document has now"),
	replaced_rules: z.number().describe("How many rules the old version had, or 0 if it is new"),
});

// There is no input for the company: the document always goes to the one that the
// user is connected to, and row-level security checks that again.
export function registerPolicyTools(
	server: McpServer,
	caller: Caller,
	fromSales: AskSales,
	embedder: Embedder,
): void {
	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a policy document",
			description: `Save a policy document for everybody in the company, so that search_sales_policy answers from it. A document with the same title is replaced completely: every rule that is missing in the new text is gone. So always give the whole document, never only the new or changed rule, and ask the user for the full text if you don't have it. Use it only when the user clearly asks for it, and use their exact words: never write, change or shorten a rule yourself. Only a company admin may use it. Put each rule on its own line, without headings. At most ${MAX_RULES} rules, ${MAX_RULE_LENGTH} characters for each rule and ${MAX_POLICY_LENGTH} in all.`,
			inputSchema: z.object({
				title: z
					.string()
					.trim()
					.min(1, "Give the document a title, such as Returns policy.")
					.max(80, "Give a title of at most 80 characters.")
					.describe("The name that answers will show as the source, such as Returns policy"),
				text: z
					.string()
					.max(
						MAX_POLICY_LENGTH,
						`The document is too large: at most ${MAX_POLICY_LENGTH} characters are allowed. Split it into documents with different titles.`,
					)
					.describe("The whole document, with one rule on each line"),
			}),
			outputSchema: savedPolicySchema,
			// It replaces the old version, and doing it twice changes nothing more.
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ title, text }) => {
			// First of all, so that a member can't even make the model work.
			if (caller.role !== "admin") {
				return adminsOnly("add or replace its policies");
			}
			const document = title.replaceAll(/\s+/g, " ");
			const policy = readPolicy(document, text);
			if ("problem" in policy) {
				return failure(`${policy.problem} ${NOT_SAVED}`);
			}
			const passages = await embedPassages(embedder, policy.passages).catch((error: unknown) => {
				// Only the kind of error, because the text belongs to the customer.
				console.error("The embedding failed:", error instanceof Error ? error.name : "unknown");
				return null;
			});
			if (!passages) {
				return failure(
					`The document could not be prepared for the search. ${NOT_SAVED} Try once more, and if it fails again, tell the user to try later.`,
				);
			}
			const replaced = await fromSales(
				async (db) => replaceDocument(db, document, passages, embedder.model),
				"write",
			);
			if (replaced === null) {
				return failure(
					"The database didn't answer, so the document may or may not be saved. It is never saved in part. Ask search_sales_policy about one of the new rules in a few minutes. Saving it again is safe.",
				);
			}
			const rules = passages.length;
			return answer(
				`"${document}" is saved with ${rules} ${rules === 1 ? "rule" : "rules"}. ${
					replaced > 0
						? `It replaced the old version, which had ${replaced}. Tell the user both numbers.`
						: "It is a new document."
				}`,
				{ document, rules, replaced_rules: replaced },
			);
		},
	);
}
