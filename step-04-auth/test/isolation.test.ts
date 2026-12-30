import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

// Sara runs one shop and Bilal another. Omar also works in Sara's shop, as a
// member, and has his own company too.
let sara: Person;
let bilal: Person;
let omar: Person;
let omarAtSaras: string;
let sarasNote: string;

async function ask(token: string, method: string, params: object): Promise<string> {
	return (await exports.default.fetch(mcpRequest(token, method, params))).text();
}

async function call(token: string, name: string, args: object = {}): Promise<string> {
	return ask(token, "tools/call", { name, arguments: args });
}

const SECRET = "Sara's secret price";

async function save(token: string, summary: string): Promise<string> {
	const answer = await call(token, "create_note", { company: "Karachi Foods", summary });
	return /\d{13}-[0-9a-f]{8}/.exec(answer)?.[0] ?? "";
}

beforeAll(async () => {
	sara = await connectNewPerson("sara@example.com");
	bilal = await connectNewPerson("bilal@example.com");
	omar = await connectNewPerson("omar@example.com");
	await addMember(sara.orgId, omar.userId, "member");
	omarAtSaras = (await connectTo(omar.browser, sara.orgId)).access;
	sarasNote = await save(sara.access, SECRET);
});

it("shows Sara her own note in every way of reading", async () => {
	expect(await call(sara.access, "list_notes")).toContain(SECRET);
	expect(await call(sara.access, "get_note", { id: sarasNote })).toContain(SECRET);
	expect(await ask(sara.access, "resources/read", { uri: `note://${sarasNote}` })).toContain(
		SECRET,
	);
});

it.each([
	["a person from another company", () => bilal.access],
	["a colleague in the same company", () => omarAtSaras],
])("hides Sara's note from %s, even with its exact ID", async (_, token) => {
	const attempts = [
		await call(token(), "list_notes"),
		await call(token(), "get_note", { id: sarasNote }),
		await ask(token(), "resources/list", {}),
		await ask(token(), "resources/read", { uri: `note://${sarasNote}` }),
		await call(token(), "delete_note", { id: sarasNote }),
	];
	for (const attempt of attempts) {
		expect(attempt).not.toContain(SECRET);
	}
	expect(attempts[1]).toContain("Note not found");
	expect(attempts[4]).toContain("Nothing was deleted");
	expect(await call(sara.access, "get_note", { id: sarasNote })).toContain(SECRET);
});

it("keeps one person's notes apart in each of their companies", async () => {
	await save(omarAtSaras, "Omar at the shop");
	expect(await call(omarAtSaras, "list_notes")).toContain("Omar at the shop");
	expect(await call(omar.access, "list_notes")).not.toContain("Omar at the shop");
});

it("ignores a company or user that the app sends", async () => {
	const answer = await call(bilal.access, "list_notes", {
		orgId: sara.orgId,
		userId: sara.userId,
	});
	expect(answer).not.toContain(SECRET);
});

it("writes the company and the person into every key", async () => {
	const { keys } = await env.NOTES.list();
	expect(keys.map((key) => key.name)).toContain(
		`org:${sara.orgId}:user:${sara.userId}:note:${sarasNote}`,
	);
	expect(keys.filter((key) => !/^org:[^:]+:user:[^:]+:note:[^:]+$/.test(key.name))).toEqual([]);
});

it("lets an admin list the members of only their own company", async () => {
	const answer = await call(sara.access, "list_company_members");
	expect(answer).toContain("sara@example.com");
	expect(answer).toContain("omar@example.com");
	expect(answer).not.toContain("bilal@example.com");
});

it("refuses the admin tool to a member, and to an admin who was just demoted", async () => {
	expect(await call(omarAtSaras, "list_company_members")).toContain("403 Forbidden");
	expect(await call(omarAtSaras, "list_company_members")).not.toContain("sara@example.com");

	// The same token, before and after the demotion.
	expect(await call(bilal.access, "list_company_members")).toContain("bilal@example.com");
	await env.AUTH_DB.prepare(`update member set role = 'member' where "userId" = ?`)
		.bind(bilal.userId)
		.run();
	expect(await call(bilal.access, "list_company_members")).toContain("403 Forbidden");
});
