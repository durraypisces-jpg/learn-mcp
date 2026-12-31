import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { copyDemo } from "../scripts/copy-demo.ts";
import { embedProducts, loadPolicies } from "../scripts/load-embeddings.ts";
import { withDatabase } from "../src/db.ts";
import { embedderOf } from "../src/embed.ts";
import { splitIntoPassages } from "../src/passages.ts";
import { connectNewPerson, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Two small shops in the shared database with nearly the same policy, and a third
// one that has no policy at all.
let sara: Person;
let bilal: Person;
let nida: Person;

const embedder = embedderOf(env);
const policy = (limit: string) => [
	{
		title: "Discount policy",
		passages: splitIntoPassages(
			`1. New customers get a discount of at most ${limit}.\n2. Broken goods must be reported.\n3. A refund is paid within 5 days.\n4. Late payments stop all new orders.\n5. Every discount needs a reason.`,
		),
	},
];

const toolAnswer = z.object({
	isError: z.boolean().optional(),
	content: z.array(z.object({ text: z.string() })),
	structuredContent: z
		.looseObject({
			abstained: z.boolean(),
			passages: z
				.array(
					z.object({
						document: z.string(),
						line: z.number(),
						rule: z.string(),
						similarity: z.number(),
					}),
				)
				.default([]),
			products: z.array(z.looseObject({ product: z.string() })).default([]),
		})
		.optional(),
});

async function call(person: Person, name: string, args: object) {
	const request = mcpRequest(person.access, "tools/call", { name, arguments: args });
	const body = await (await exports.default.fetch(request)).text();
	const message: unknown = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
	const { result } = z.object({ result: toolAnswer }).parse(message);
	return { ...result, text: result.content[0]?.text ?? "", data: result.structuredContent };
}

const askPolicy = async (person: Person, question: string) =>
	call(person, "search_sales_policy", { question });

beforeAll(async () => {
	sara = await connectNewPerson("sara@search.example");
	bilal = await connectNewPerson("bilal@search.example");
	nida = await connectNewPerson("nida@search.example");
	await withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		await loadPolicies(client, embedder, sara.orgId, policy("5%"));
		await loadPolicies(client, embedder, bilal.orgId, policy("15%"));
		await copyDemo(client, sara.orgId);
		await embedProducts(client, embedder, sara.orgId);
	});
});

describe("search_sales_policy", () => {
	it("finds the rule and names its document and line", async () => {
		const { data, text } = await askPolicy(sara, "Is there a discount for a first-time customer?");
		expect(data?.abstained).toBe(false);
		expect(data?.passages[0]).toMatchObject({
			document: "Discount policy",
			line: 1,
			rule: "1. New customers get a discount of at most 5%.",
		});
		expect(text).toContain("Discount policy, line 1");
		expect(text).toContain("name the document and the line");
	});

	it("gives at most three rules, the closest first, and none below the threshold", async () => {
		const { data } = await askPolicy(sara, "new customers discount refund broken goods payments");
		const scores = data?.passages.map(({ similarity }) => similarity) ?? [];
		expect(scores.length).toBeGreaterThan(1);
		expect(scores.length).toBeLessThanOrEqual(3);
		expect(scores).toEqual(scores.toSorted((a, b) => b - a));
		expect(Math.min(...scores)).toBeGreaterThanOrEqual(embedder.threshold);
	});

	it("abstains when no rule is close enough, and gives no rule at all", async () => {
		const { data, text, isError } = await askPolicy(sara, "What are our opening hours on Friday?");
		expect(isError).toBeFalsy();
		expect(data).toMatchObject({ abstained: true, passages: [] });
		expect(text).toContain("don't cover this question");
		expect(text).not.toContain("line ");
	});

	// The proof for the submission checklist.
	it("answers each company from its own policy, and never from the other one's", async () => {
		const question = "Is there a discount for new customers?";
		const [hers, his] = [await askPolicy(sara, question), await askPolicy(bilal, question)];
		expect(hers.text).toContain("at most 5%");
		expect(hers.text).not.toContain("15%");
		expect(his.text).toContain("at most 15%");
		expect(his.text).not.toContain("at most 5%");
	});

	it("tells a company without policies nothing about those of others", async () => {
		const { data, text } = await askPolicy(nida, "1. New customers get a discount of at most 15%.");
		expect(data).toMatchObject({ abstained: true, passages: [] });
		expect(text).toContain("no policy documents yet");
	});

	it("ignores a company that somebody puts into the input", async () => {
		const { text } = await call(sara, "search_sales_policy", {
			question: "Is there a discount for new customers?",
			org_id: bilal.orgId,
			company: bilal.orgId,
		});
		expect(text).not.toContain("15%");
	});

	it("doesn't compare with rules that another model embedded, and doesn't call that 'not covered'", async () => {
		const omar = await connectNewPerson("omar@search.example");
		await withDatabase(env.ADMIN_DATABASE_URL, async (client) =>
			loadPolicies(client, { ...embedder, model: "an-older-model" }, omar.orgId, policy("5%")),
		);
		const { isError, text } = await askPolicy(omar, "Is there a discount for new customers?");
		expect(isError).toBe(true);
		expect(text).toContain("prepared for the search again");
	});

	it("says that it couldn't search when the model doesn't answer", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { EMBEDDER, AI } = env;
		Object.assign(env, {
			EMBEDDER: "workers-ai",
			AI: { run: async () => ({ data: [[1, 2, 3]] }) },
		});
		try {
			const { isError, text } = await askPolicy(sara, "A secret question about discounts");
			expect(isError).toBe(true);
			expect(text).toContain("couldn't search");
			expect(JSON.stringify(log.mock.calls)).not.toContain("secret question");
		} finally {
			Object.assign(env, { EMBEDDER, AI });
		}
	});
});

describe("find_products", () => {
	it("finds a product by its description, with its price", async () => {
		const { data, text } = await call(sara, "find_products", { description: "dirt from clothes" });
		expect(data?.products[0]).toMatchObject({ product: "Laundry Powder", category: "Household" });
		expect(text).toContain("PKR");
	});

	it("abstains when the company sells nothing like it", async () => {
		const { data, text } = await call(sara, "find_products", { description: "a gaming laptop" });
		expect(data).toMatchObject({ abstained: true, products: [] });
		expect(text).toContain("No product of this company");
	});

	it("gives not more products than asked for", async () => {
		const { data } = await call(sara, "find_products", { description: "salt snack", limit: 1 });
		expect(data?.products).toHaveLength(1);
	});

	it("shows another company none of them", async () => {
		const { data } = await call(bilal, "find_products", { description: "dirt from clothes" });
		expect(data).toMatchObject({ abstained: true, products: [] });
	});
});
