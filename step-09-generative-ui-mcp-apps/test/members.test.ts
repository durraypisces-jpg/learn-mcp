import { env, exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { addMember, connectNewPerson, connectTo, mcpRequest } from "./sign-in.ts";
import type { Answer, Person } from "./sign-in.ts";

async function send(token: string, name: string, args: object = {}): Promise<Response> {
	return exports.default.fetch(mcpRequest(token, "tools/call", { name, arguments: args }));
}

async function call(token: string, name: string, args: object = {}): Promise<string> {
	return (await send(token, name, args)).text();
}

// Nobody can verify an address yet, so the test does what an operator would do.
async function verify({ userId }: Person): Promise<void> {
	await env.AUTH_DB.prepare(`update user set "emailVerified" = 1 where id = ?`).bind(userId).run();
}

async function rolesIn(orgId: string): Promise<Record<string, string>> {
	const { results } = await env.AUTH_DB.prepare(
		`select user.email, member.role from member join user on user.id = member."userId" where "organizationId" = ?`,
	)
		.bind(orgId)
		.all();
	const rows = z.array(z.object({ email: z.string(), role: z.string() })).parse(results);
	return Object.fromEntries(rows.map(({ email, role }) => [email, role]));
}

// The invitation as the person's own page shows it.
async function invitationOn(person: Person): Promise<string> {
	const page = await (await person.browser.get("/invitations")).text();
	return /name="invitation" value="([^"]+)"/.exec(page)?.[1] ?? "";
}

const accept = async (person: Person, invitationId: string): Promise<Answer> =>
	person.browser.post("/organization/accept-invitation", { invitationId });

let companies = 0;

// A company with an admin and a member, and a stranger in a company of their own.
async function newCompany() {
	companies += 1;
	const site = `team${companies}.example`;
	const admin = await connectNewPerson(`admin@${site}`);
	const omar = await connectNewPerson(`omar@${site}`);
	const stranger = await connectNewPerson(`stranger@${site}`);
	await addMember(admin.orgId, omar.userId, "member");
	const omarHere = (await connectTo(omar.browser, admin.orgId)).access;
	return { admin, omar, omarHere, stranger, site };
}

it("brings an invited person in, after they accept with a verified address", async () => {
	const { admin, stranger, site } = await newCompany();
	const email = `stranger@${site}`;
	expect(await call(admin.access, "invite_member", { email })).toContain("is invited as member");
	// Invited is not yet in.
	expect(await rolesIn(admin.orgId)).not.toHaveProperty([email]);
	await verify(stranger);
	expect((await accept(stranger, await invitationOn(stranger))).status).toBe(200);
	expect(await rolesIn(admin.orgId)).toMatchObject({ [email]: "member" });
	const { access } = await connectTo(stranger.browser, admin.orgId);
	expect(await call(access, "list_my_companies")).toContain("admin's company (member), this");
});

it("shows and gives nothing to an unverified address", async () => {
	const { admin, stranger, site } = await newCompany();
	await call(admin.access, "invite_member", { email: `stranger@${site}` });
	const page = await stranger.browser.get("/invitations");
	expect(page.status).toBe(403);
	expect(await page.text()).not.toContain("admin&#39;s company");
	const id = await env.AUTH_DB.prepare("select id from invitation where email = ?")
		.bind(`stranger@${site}`)
		.first("id");
	expect((await accept(stranger, String(id))).status).toBe(403);
	expect(await rolesIn(admin.orgId)).not.toHaveProperty([`stranger@${site}`]);
});

it("lets nobody accept somebody else's invitation", async () => {
	const { admin, omar, stranger, site } = await newCompany();
	const { orgId } = stranger;
	await call(stranger.access, "invite_member", { email: `admin@${site}`, role: "admin" });
	await verify(admin);
	await verify(omar);
	const id = await invitationOn(admin);
	expect(id).not.toBe("");
	expect(await invitationOn(omar)).toBe("");
	expect((await accept(omar, id)).status).toBe(403);
	expect(Object.keys(await rolesIn(orgId))).toEqual([`stranger@${site}`]);
});

it("keeps only the newest invitation, with its role", async () => {
	const { admin, stranger, site } = await newCompany();
	const email = `stranger@${site}`;
	await verify(stranger);
	await call(admin.access, "invite_member", { email, role: "admin" });
	const old = await invitationOn(stranger);
	// The same address, written another way.
	await call(admin.access, "invite_member", { email: email.toUpperCase(), role: "member" });
	expect((await accept(stranger, old)).status).toBe(400);
	expect((await accept(stranger, await invitationOn(stranger))).status).toBe(200);
	expect(await rolesIn(admin.orgId)).toMatchObject({ [email]: "member" });
	expect(await call(admin.access, "invite_member", { email })).toContain(
		"a member of this company",
	);
});

it("stops a removed member at the next request, with the same token", async () => {
	const { admin, omar, omarHere, site } = await newCompany();
	expect((await send(omarHere, "list_my_companies")).status).toBe(200);
	const answer = await call(admin.access, "remove_member", { email: `Omar@${site}` });
	expect(answer).toContain("no longer in this company");
	expect((await send(omarHere, "list_my_companies")).status).toBe(403);
	// His own company is still his.
	expect((await send(omar.access, "list_my_companies")).status).toBe(200);
});

it("closes the invitations for a removed person and by a removed admin", async () => {
	const { admin, omar, omarHere, stranger, site } = await newCompany();
	await env.AUTH_DB.prepare(
		`update member set role = 'admin' where "organizationId" = ? and "userId" = ?`,
	)
		.bind(admin.orgId, omar.userId)
		.run();
	await verify(stranger);
	await call(omarHere, "invite_member", { email: `stranger@${site}`, role: "admin" });
	const id = await invitationOn(stranger);
	expect(id).not.toBe("");
	await call(admin.access, "remove_member", { email: `omar@${site}` });
	expect(await invitationOn(stranger)).toBe("");
	expect((await accept(stranger, id)).status).toBe(400);
});

it("refuses both tools to a member", async () => {
	const { admin, omarHere, site } = await newCompany();
	const before = await rolesIn(admin.orgId);
	const invite = { email: `stranger@${site}`, role: "admin" };
	expect(await call(omarHere, "invite_member", invite)).toContain("403 Forbidden");
	const removal = { email: `admin@${site}` };
	expect(await call(omarHere, "remove_member", removal)).toContain("403 Forbidden");
	expect(await rolesIn(admin.orgId)).toEqual(before);
});

it("never removes a person of another company, and doesn't say that they exist", async () => {
	const { admin, stranger, site } = await newCompany();
	const theirs = await call(admin.access, "remove_member", { email: `stranger@${site}` });
	const nobodys = await call(admin.access, "remove_member", { email: `nobody@${site}` });
	expect(theirs).toContain("Nobody was removed");
	expect(theirs.replaceAll("stranger@", "nobody@")).toBe(nobodys);
	expect(await rolesIn(stranger.orgId)).toEqual({ [`stranger@${site}`]: "admin" });
});

it("never removes the only admin", async () => {
	const { admin, site } = await newCompany();
	const invitation = { email: `new@${site}` };
	await call(admin.access, "invite_member", invitation);
	const answer = await call(admin.access, "remove_member", { email: `admin@${site}` });
	expect(answer).toContain("the only admin");
	expect(await rolesIn(admin.orgId)).toMatchObject({ [`admin@${site}`]: "admin" });
	// Nothing else happened either.
	const open = env.AUTH_DB.prepare("select status from invitation where email = ?");
	expect(await open.bind(`new@${site}`).first("status")).toBe("pending");
});

it("leaves one admin when two remove each other at the same moment", async () => {
	const { admin, omar, omarHere, site } = await newCompany();
	await env.AUTH_DB.prepare(
		`update member set role = 'admin' where "organizationId" = ? and "userId" = ?`,
	)
		.bind(admin.orgId, omar.userId)
		.run();
	await Promise.all([
		call(admin.access, "remove_member", { email: `omar@${site}` }),
		call(omarHere, "remove_member", { email: `admin@${site}` }),
	]);
	expect(Object.values(await rolesIn(admin.orgId))).toEqual(["admin"]);
});

it("keeps a person in a company only once", async () => {
	const { admin, omar } = await newCompany();
	await expect(addMember(admin.orgId, omar.userId, "admin")).rejects.toThrow("UNIQUE");
});

it("allows 50 open invitations, and then no more", async () => {
	const { admin, site } = await newCompany();
	const later = new Date(Date.now() + 60_000).toISOString();
	const add = env.AUTH_DB.prepare(
		`insert into invitation (id, "organizationId", email, role, status, "expiresAt", "createdAt", "inviterId") values (?, ?, ?, 'member', 'pending', ?, ?, ?)`,
	);
	await env.AUTH_DB.batch(
		Array.from({ length: 50 }, (_, index) =>
			add.bind(crypto.randomUUID(), admin.orgId, `p${index}@${site}`, later, later, admin.userId),
		),
	);
	const one = await call(admin.access, "invite_member", { email: `more@${site}` });
	expect(one).toContain("50 open invitations");
	// Replacing one of them is still possible.
	expect(await call(admin.access, "invite_member", { email: `p1@${site}` })).toContain(
		"is invited",
	);
});

it("asks a person who isn't signed in to sign in first", async () => {
	const page = await exports.default.fetch(`${env.BETTER_AUTH_URL}/invitations`);
	expect(await page.text()).toContain("Sign in");
});
