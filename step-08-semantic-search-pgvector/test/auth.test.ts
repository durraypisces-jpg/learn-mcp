import { env, exports } from "cloudflare:workers";
import { expect, it, vi } from "vite-plus/test";
import { createAuth } from "../src/auth.ts";
import { fetchKnownApp } from "../src/known-apps.ts";
import {
	addMember,
	allow,
	askForToken,
	BASE,
	Browser,
	CHATGPT,
	CLAUDE,
	connectNewPerson,
	mcpRequest,
	PASSWORD,
	removeMember,
	signedPart,
	startConnecting,
} from "./sign-in.ts";

async function mcpStatus(token: string | null): Promise<number> {
	const response = await exports.default.fetch(mcpRequest(token, "tools/list"));
	await response.text();
	return response.status;
}

it("answers a call without a token with 401 and says where to sign in", async () => {
	const response = await exports.default.fetch(mcpRequest(null, "tools/list"));
	expect(response.status).toBe(401);
	const where = /resource_metadata="([^"]+)"/.exec(
		response.headers.get("WWW-Authenticate") ?? "",
	)?.[1];
	const metadata = await exports.default.fetch(where ?? "");
	expect(await metadata.json()).toMatchObject({
		resource: `${BASE}/mcp`,
		authorization_servers: [`${BASE}/api/auth`],
	});
});

it("refuses a made-up token and a changed one", async () => {
	const { access } = await connectNewPerson("changed@example.com");
	expect(await mcpStatus(access)).toBe(200);
	expect(await mcpStatus("made-up")).toBe(401);
	// The middle part holds the claims. Another company there breaks the signature.
	const [head, body = "", signature] = access.split(".");
	const claims = atob(body.replaceAll("-", "+").replaceAll("_", "/"));
	const changed = btoa(claims.replace(/"sub":"[^"]+"/, '"sub":"someone-else"')).replaceAll("=", "");
	expect(await mcpStatus(`${head}.${changed}.${signature}`)).toBe(401);
});

it("refuses a token after its 10 minutes", async () => {
	const { access } = await connectNewPerson("late@example.com");
	vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000, toFake: ["Date"] });
	try {
		expect(await mcpStatus(access)).toBe(401);
	} finally {
		vi.useRealTimers();
	}
});

it("stores a hash instead of the password", async () => {
	await connectNewPerson("hash@example.com");
	const { results } = await env.AUTH_DB.prepare("select password from account").all();
	expect(results.length).toBeGreaterThan(0);
	expect(JSON.stringify(results)).not.toContain(PASSWORD);
});

it("gives each new person an own company, as its admin", async () => {
	const one = await connectNewPerson("one@shop.example.com");
	const two = await connectNewPerson("two@shop.example.com");
	expect(one.orgId).not.toBe(two.orgId);
	const { results } = await env.AUTH_DB.prepare(`select role from member where "userId" in (?, ?)`)
		.bind(one.userId, two.userId)
		.all();
	expect(results).toEqual([{ role: "admin" }, { role: "admin" }]);
});

it("stops a removed person at the next request, and gives no new token", async () => {
	const { access, refresh, orgId, userId } = await connectNewPerson("removed@example.com");
	await removeMember(orgId, userId);
	expect(await mcpStatus(access)).toBe(403);
	const answer = await askForToken({ grant_type: "refresh_token", refresh_token: refresh });
	expect(answer.status).toBeGreaterThanOrEqual(400);
	expect(answer.body["access_token"]).toBeUndefined();
});

it("gives a new token for a refresh token", async () => {
	const { refresh } = await connectNewPerson("refresh@example.com");
	const answer = await askForToken({ grant_type: "refresh_token", refresh_token: refresh });
	expect(await mcpStatus(String(answer.body["access_token"]))).toBe(200);
});

it("asks a person with two companies to choose one", async () => {
	const owner = await connectNewPerson("owner@example.com");
	const guest = await connectNewPerson("guest@example.com");
	await addMember(owner.orgId, guest.userId, "member");

	const { address, verifier } = await startConnecting(guest.browser, CLAUDE);
	expect(address).toContain("/choose-company?");
	const page = await (await guest.browser.get(address)).text();
	expect(page).toContain("owner&#39;s company");

	await guest.browser.post("/organization/set-active", { organizationId: owner.orgId });
	const next = await guest.browser.post("/oauth2/continue", {
		postLogin: true,
		oauth_query: signedPart(address),
	});
	const { access } = await allow(guest.browser, String(next.body["url"]), verifier);
	expect(atob(access.split(".")[1] ?? "")).toContain(owner.orgId);
	await removeMember(owner.orgId, guest.userId);
	expect(await mcpStatus(access)).toBe(403);
});

it("doesn't let a person choose a company that isn't theirs", async () => {
	const owner = await connectNewPerson("private@example.com");
	const stranger = await connectNewPerson("stranger@example.com");
	const answer = await stranger.browser.post("/organization/set-active", {
		organizationId: owner.orgId,
	});
	expect(answer.status).toBeGreaterThanOrEqual(400);
});

// Only the tools change who is in a company, because only they know our rules,
// such as closing the invitations that a removed person made.
it("closes Better Auth's own ways to change a company, also for its admin", async () => {
	const boss = await connectNewPerson("boss@example.com");
	const clerk = await connectNewPerson("clerk@example.com");
	await addMember(boss.orgId, clerk.userId, "member");
	for (const path of [
		"invite-member",
		"cancel-invitation",
		"remove-member",
		"update-member-role",
		"add-member",
		"leave",
		"update",
		"delete",
	]) {
		const { status } = await boss.browser.post(`/organization/${path}`, {
			organizationId: boss.orgId,
			memberIdOrEmail: "clerk@example.com",
			email: "friend@example.com",
			role: "admin",
		});
		expect(status, path).toBe(404);
	}
});

it("doesn't accept an invitation to an unverified email address", async () => {
	const admin = await connectNewPerson("inviter@example.com");
	const invited = await connectNewPerson("invited@example.com");
	const invite = { name: "invite_member", arguments: { email: "invited@example.com" } };
	const answer = await exports.default.fetch(mcpRequest(admin.access, "tools/call", invite));
	expect(await answer.text()).toContain("is invited");
	const id = await env.AUTH_DB.prepare("select id from invitation where email = ?")
		.bind("invited@example.com")
		.first("id");
	expect(id).toBeTruthy();
	const invitation = { invitationId: String(id) };
	expect((await invited.browser.post("/organization/accept-invitation", invitation)).status).toBe(
		403,
	);
	// Not because the address is closed: Better Auth asks for a verified email.
	const auth = createAuth(env.AUTH_DB, BASE, env.BETTER_AUTH_SECRET);
	const headers = new Headers({ cookie: invited.browser.cookie });
	await expect(auth.api.acceptInvitation({ body: invitation, headers })).rejects.toThrow(/verif/i);
});

it("doesn't tell a member the colleagues' email addresses in another way", async () => {
	const admin = await connectNewPerson("hidden@example.com");
	const member = await connectNewPerson("curious@example.com");
	await addMember(admin.orgId, member.userId, "member");
	for (const path of ["list-members", "get-full-organization", "list-invitations"]) {
		const address = `/api/auth/organization/${path}?organizationId=${admin.orgId}`;
		expect((await member.browser.get(address)).status).toBe(404);
	}
});

it("gives no token for another server", async () => {
	const { browser } = await connectNewPerson("elsewhere@example.com");
	const { address } = await startConnecting(browser, CLAUDE, {
		resource: "https://other.example.org/mcp",
	});
	expect(address).toContain("error=invalid_target");
});

it("refuses a token without a signature", async () => {
	const { access } = await connectNewPerson("unsigned@example.com");
	const head = btoa(JSON.stringify({ alg: "none", typ: "at+jwt" })).replaceAll("=", "");
	expect(await mcpStatus(`${head}.${access.split(".")[1]}.`)).toBe(401);
});

it("knows ChatGPT too, and shows the person who is asking", async () => {
	const browser = new Browser();
	const { address } = await startConnecting(browser, CHATGPT);
	const { body } = await browser.signUp("chat@example.com", { oauth_query: signedPart(address) });
	const page = await (await browser.get(String(body["url"]))).text();
	expect(page).toContain("Allow ChatGPT?");
	expect(page).toContain("chatgpt.com");
	expect(page).toContain("chat@example.com");
});

it("refuses an app that is not on the list, and fetches nothing for it", async () => {
	const { address } = await startConnecting(new Browser(), {
		client_id: "https://evil.example.org/client.json",
		redirect_uris: ["https://evil.example.org/callback"],
	});
	expect(address).not.toContain("/sign-in");
	expect(address.startsWith("https://evil")).toBe(false);
	expect(fetch).not.toHaveBeenCalled();
});

it("refuses to send the code to another address than the app's own", async () => {
	const { address } = await startConnecting(new Browser(), CLAUDE, {
		redirect_uri: "https://evil.example.org/callback",
	});
	expect(address).not.toContain("/sign-in");
	expect(address.startsWith("https://evil")).toBe(false);
});

it("doesn't let a signed-in person register an app", async () => {
	const { browser } = await connectNewPerson("maker@example.com");
	const app = { client_name: "Mine", redirect_uris: ["https://evil.example.org/callback"] };
	expect((await browser.post("/oauth2/create-client", app)).status).toBeGreaterThanOrEqual(400);
	expect((await browser.post("/oauth2/register", app)).status).toBeGreaterThanOrEqual(400);
});

it("refuses a changed consent request and one from another website", async () => {
	const { browser } = await connectNewPerson("consent@example.com");
	const { address } = await startConnecting(browser, CLAUDE, { prompt: "consent" });
	expect(address).toContain("/consent?");
	const changed = address.replace("scope=sales", "scope=everything");
	expect((await browser.get(changed)).status).toBe(400);
	const answer = await browser.post(
		"/oauth2/consent",
		{ accept: true, oauth_query: signedPart(address) },
		"https://evil.example.org",
	);
	expect(answer.status).toBe(403);
});

it("slows down somebody who keeps guessing a password", async () => {
	await new Browser().signUp("target@example.com");
	const guesser = new Browser();
	const statuses: Array<number> = [];
	for (let guess = 0; guess < 5; guess += 1) {
		const body = { email: "target@example.com", password: `wrong password ${guess}` };
		statuses.push((await guesser.post("/sign-in/email", body)).status);
	}
	expect(statuses[0]).toBe(401);
	expect(statuses.at(-1)).toBe(429);
});

it("shows a person's name as text, never as HTML", async () => {
	const browser = new Browser();
	const { address } = await startConnecting(browser, CLAUDE);
	const { body } = await browser.signUp("html@example.com", {
		name: "<script>alert(1)</script>",
		oauth_query: signedPart(address),
	});
	const page = await (await browser.get(String(body["url"]))).text();
	expect(page).not.toContain("<script>alert");
	expect(page).toContain("&#60;script&#62;alert");
});

it.each([301, 302, 303, 307, 308])("refuses an app document that answers %i", async (status) => {
	vi.mocked(fetch).mockResolvedValue(
		new Response(null, { status, headers: { Location: "https://evil.example.org/" } }),
	);
	await expect(fetchKnownApp(CLAUDE.client_id)).rejects.toThrow("redirect");
});

it("accepts 304, which means that our copy is still good", async () => {
	vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 304 }));
	const response = await fetchKnownApp(CLAUDE.client_id, {
		headers: { "If-None-Match": '"v1"' },
	});
	expect(response.status).toBe(304);
	expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
});
