import { env, exports } from "cloudflare:workers";
import { z } from "zod";

export const BASE: string = env.BETTER_AUTH_URL;
export const PASSWORD = "a long test password";

// Copies of what the two apps publish, read on 30 December 2026.
export const CLAUDE = {
	client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
	client_name: "Claude",
	redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
	grant_types: [
		"authorization_code",
		"refresh_token",
		"urn:ietf:params:oauth:grant-type:jwt-bearer",
	],
	response_types: ["code"],
	token_endpoint_auth_method: "none",
};
export const CHATGPT = {
	client_id: "https://chatgpt.com/oauth/client.json",
	client_name: "ChatGPT",
	redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
	grant_types: [
		"authorization_code",
		"refresh_token",
		"urn:ietf:params:oauth:grant-type:jwt-bearer",
	],
	response_types: ["code"],
	token_endpoint_auth_method: "private_key_jwt",
	token_endpoint_auth_signing_alg: "RS256",
	jwks_uri: "https://chatgpt.com/oauth/jwks.json",
};

export function appDocument(address: string): object | undefined {
	return [CLAUDE, CHATGPT].find((app) => app.client_id === address);
}

function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

// The parts of the server's answers that the tests look at.
const answerBody = z.object({
	id: z.string().optional(),
	url: z.string().optional(),
	access_token: z.string().optional(),
	refresh_token: z.string().optional(),
});
export type Answer = { status: number; body: z.infer<typeof answerBody> };

async function read(response: Response): Promise<Answer> {
	const isJson = response.headers.get("Content-Type")?.includes("application/json");
	const text = isJson ? await response.text() : "";
	return { status: response.status, body: answerBody.parse(JSON.parse(text || "{}") ?? {}) };
}

let visitors = 0;

// One person's browser: it keeps the cookie and has its own network address,
// so one test's sign-ins don't use up another's rate limit.
export class Browser {
	cookie = "";
	readonly address = `192.0.2.${(visitors += 1)}`;

	async get(path: string): Promise<Response> {
		return exports.default.fetch(
			new Request(new URL(path, BASE), {
				headers: { cookie: this.cookie, "cf-connecting-ip": this.address },
				redirect: "manual",
			}),
		);
	}

	async post(path: string, body: object, origin = BASE): Promise<Answer> {
		const response = await exports.default.fetch(
			new Request(`${BASE}/api/auth${path}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					origin,
					cookie: this.cookie,
					"cf-connecting-ip": this.address,
				},
				body: JSON.stringify(body),
			}),
		);
		const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
		if (cookies.length > 0) {
			this.cookie = cookies.join("; ");
		}
		return read(response);
	}

	async signUp(email: string, extra: object = {}): Promise<Answer> {
		return this.post("/sign-up/email", {
			name: email.split("@")[0],
			email,
			password: PASSWORD,
			...extra,
		});
	}
}

export type Connection = { address: string; verifier: string };

// What an app does first: send the person's browser to our sign-in.
export async function startConnecting(
	browser: Browser,
	app: { client_id: string; redirect_uris: Array<string> },
	changes: Record<string, string> = {},
): Promise<Connection> {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const query = new URLSearchParams({
		response_type: "code",
		client_id: app.client_id,
		redirect_uri: app.redirect_uris[0] ?? "",
		scope: "notes offline_access",
		state: "from-the-app",
		code_challenge: base64url(new Uint8Array(digest)),
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
		...changes,
	});
	const response = await browser.get(`/api/auth/oauth2/authorize?${query}`);
	return { address: response.headers.get("location") ?? "", verifier };
}

export function signedPart(address: string): string {
	return new URL(address, BASE).search.slice(1);
}

export async function askForToken(fields: Record<string, string>): Promise<Answer> {
	const response = await exports.default.fetch(
		new Request(`${BASE}/api/auth/oauth2/token`, {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				// All of an app's token requests come from the app's own address.
				"cf-connecting-ip": "198.51.100.1",
			},
			body: new URLSearchParams({
				client_id: CLAUDE.client_id,
				resource: `${BASE}/mcp`,
				...fields,
			}),
		}),
	);
	return read(response);
}

export type Tokens = { access: string; refresh: string };

// The last part, from pressing Allow to the tokens.
export async function allow(browser: Browser, consent: string, verifier: string): Promise<Tokens> {
	const { body } = await browser.post("/oauth2/consent", {
		accept: true,
		oauth_query: signedPart(consent),
	});
	const { body: tokens } = await askForToken({
		grant_type: "authorization_code",
		code: new URL(String(body["url"])).searchParams.get("code") ?? "",
		redirect_uri: CLAUDE.redirect_uris[0] ?? "",
		code_verifier: verifier,
	});
	return z
		.object({ access_token: z.string(), refresh_token: z.string() })
		.transform((t) => ({ access: t.access_token, refresh: t.refresh_token }))
		.parse(tokens);
}

export type Person = Tokens & { browser: Browser; userId: string; orgId: string };

// A new person signs up and connects Claude to their own company.
export async function connectNewPerson(email: string): Promise<Person> {
	const browser = new Browser();
	const { address, verifier } = await startConnecting(browser, CLAUDE);
	const { body } = await browser.signUp(email, { oauth_query: signedPart(address) });
	const tokens = await allow(browser, String(body["url"]), verifier);
	const row = await env.AUTH_DB.prepare(
		`select user.id as "userId", "organizationId" as "orgId" from user join member on "userId" = user.id where email = ?`,
	)
		.bind(email)
		.first();
	return { browser, ...tokens, ...z.object({ userId: z.string(), orgId: z.string() }).parse(row) };
}

export function mcpRequest(token: string | null, method: string, params: object = {}): Request {
	return new Request(`${BASE}/mcp`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			...(token && { Authorization: `Bearer ${token}` }),
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

export async function addMember(orgId: string, userId: string, role: string): Promise<void> {
	await env.AUTH_DB.prepare(
		`insert into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, ?)`,
	)
		.bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
		.run();
}

export async function removeMember(orgId: string, userId: string): Promise<void> {
	await env.AUTH_DB.prepare(`delete from member where "organizationId" = ? and "userId" = ?`)
		.bind(orgId, userId)
		.run();
}

// Connects Claude again, this time for the given company.
export async function connectTo(browser: Browser, orgId: string): Promise<Tokens> {
	const { address, verifier } = await startConnecting(browser, CLAUDE);
	await browser.post("/organization/set-active", { organizationId: orgId });
	const { body } = await browser.post("/oauth2/continue", {
		postLogin: true,
		oauth_query: signedPart(address),
	});
	return allow(browser, String(body.url), verifier);
}
