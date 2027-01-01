import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import { withDatabase } from "../src/db.ts";
import { DIMENSIONS } from "../src/embed.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Sara and Bilal are admins of two companies in the same database, and the clerk
// is a member of Sara's.
let sara: Person;
let bilal: Person;
let clerk: string;

const TITLE = "Returns policy";
const OLD =
	"1. Broken goods can be returned.\n2. A refund is paid in cash.\n\n3. Opened food stays sold.";

async function call(token: string, name: string, args: object): Promise<string> {
	const request = mcpRequest(token, "tools/call", { name, arguments: args });
	return (await exports.default.fetch(request)).text();
}

const add = async (token: string, title: string, text: string) =>
	call(token, "add_policy_document", { title, text });

async function linesOf({ orgId }: Person): Promise<Array<string>> {
	return withDatabase(env.ADMIN_DATABASE_URL, async (client) => {
		const { rows } = await client.query<{ rule: string }>(
			`SELECT d.title || ' ' || p.line || ': ' || p.content AS rule
			FROM policy_documents AS d JOIN policy_passages AS p USING (org_id, document_id)
			WHERE org_id = $1 ORDER BY d.title, p.line`,
			[orgId],
		);
		return rows.map(({ rule }) => rule);
	});
}

const SAVED = [
	`${TITLE} 1: 1. Broken goods can be returned.`,
	`${TITLE} 2: 2. A refund is paid in cash.`,
	`${TITLE} 4: 3. Opened food stays sold.`,
];

beforeAll(async () => {
	sara = await connectNewPerson("sara@policies.example");
	bilal = await connectNewPerson("bilal@policies.example");
	const person = await connectNewPerson("clerk@policies.example");
	await addMember(sara.orgId, person.userId, "member");
	clerk = (await connectTo(person.browser, sara.orgId)).access;
	for (const { access } of [sara, bilal]) {
		expect(await add(access, TITLE, OLD)).toContain("is a new document");
	}
});

it("saves one rule for each line, and the search finds it at once", async () => {
	expect(await linesOf(sara)).toEqual(SAVED);
	const found = await call(clerk, "search_sales_policy", { question: "Is a refund paid in cash?" });
	expect(found).toContain(`${TITLE}, line 2`);
});

it("replaces the whole old version, only in the admin's own company", async () => {
	const saved = await add(sara.access, "  returns   POLICY ", "1. A refund is paid by card.");
	expect(saved).toContain("replaced the old version, which had 3");
	// Another spelling of the title is still the same document.
	expect(await linesOf(sara)).toEqual(["returns POLICY 1: 1. A refund is paid by card."]);
	expect(await linesOf(bilal)).toEqual(SAVED);
	await add(sara.access, TITLE, OLD);
	expect(await linesOf(sara)).toEqual(SAVED);
});

it("refuses a member, and doesn't ask the model for them", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const { EMBEDDER, AI } = env;
	const run = vi.fn<() => Promise<object>>(async () => ({}));
	Object.assign(env, { EMBEDDER: "workers-ai", AI: { run } });
	try {
		expect(await add(clerk, TITLE, "1. Clerks decide.")).toContain("403 Forbidden");
		expect(run).not.toHaveBeenCalled();
	} finally {
		Object.assign(env, { EMBEDDER, AI });
		log.mockRestore();
	}
	expect(await linesOf(sara)).toEqual(SAVED);
});

it.each([
	["an empty text", " \n\n ", "is empty"],
	["a damaged text", "1. Ref\uFFFDnds are paid.", "can't be read"],
	["a file that isn't text", "PK\u0003\u0004 rules", "can't be read"],
	["a line without words", "1. A refund is paid.\n-----", "Line 2 has no words"],
	["too many rules", "A rule.\n".repeat(101), "has 101 rules"],
	["a rule that is too long", `1. ${"long ".repeat(250)}`, "Line 1 has"],
	["a text that is too large", "A rule.\n".repeat(3000), "too large"],
])("refuses %s and keeps the old version", async (_what, text, problem) => {
	expect(await add(sara.access, TITLE, text)).toContain(problem);
	expect(await linesOf(sara)).toEqual(SAVED);
});

it("keeps the old version when the model fails, and logs none of the text", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const { EMBEDDER, AI } = env;
	Object.assign(env, { EMBEDDER: "workers-ai", AI: { run: async () => ({ data: [[1]] }) } });
	try {
		const saved = await add(sara.access, TITLE, "1. A secret rule.");
		expect(saved).toContain("Nothing was saved");
		expect(JSON.stringify(log.mock.calls)).not.toContain("secret rule");
	} finally {
		Object.assign(env, { EMBEDDER, AI });
		log.mockRestore();
	}
	expect(await linesOf(sara)).toEqual(SAVED);
});

it("keeps the old version when the database refuses one of the new rules", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const { EMBEDDER, AI } = env;
	// The second embedding has numbers that are too large for pgvector. So Postgres refuses
	// it after the old rules were already deleted in the same transaction.
	const data = [0.5, 1e39].map((number) => Array.from({ length: DIMENSIONS }, () => number));
	Object.assign(env, { EMBEDDER: "workers-ai", AI: { run: async () => ({ data }) } });
	try {
		const saved = await add(sara.access, TITLE, "1. A new rule.\n2. Another new rule.");
		expect(saved).toContain("never saved in part");
		// 22003 is Postgres's code for "this number is out of range".
		expect(JSON.stringify(log.mock.calls)).toContain("22003");
	} finally {
		Object.assign(env, { EMBEDDER, AI });
		log.mockRestore();
	}
	expect(await linesOf(sara)).toEqual(SAVED);
});

it("saves one whole version when two admins replace a document at the same moment", async () => {
	const versions = ["A", "B"].map((name) => `1. First ${name}.\n2. Second ${name}.`);
	await Promise.all(versions.map(async (text) => add(sara.access, "Opening hours", text)));
	const lines = (await linesOf(sara)).filter((line) => line.startsWith("Opening"));
	expect(
		["A", "B"].map((name) => [
			`Opening hours 1: 1. First ${name}.`,
			`Opening hours 2: 2. Second ${name}.`,
		]),
	).toContainEqual(lines);
});
