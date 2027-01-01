import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth.ts";
import style from "./browser.css?raw";
import script from "./browser.js?raw";
import { getRole, listCompanies } from "./companies.ts";
import { knownAppName } from "./known-apps.ts";
import { listInvitations } from "./members.ts";

const HEADERS = {
	// Only our own script and style may run, and no other site may show these
	// pages in a frame, where it could trick a person into pressing Allow.
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cache-Control": "no-store",
};

// Names come from people, so they must never be read as HTML.
function escape(text: string): string {
	return text.replaceAll(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, content: string, status = 200): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Stockroom Sales</title>
<link rel="stylesheet" href="/browser.css">
<script type="module" src="/browser.js"></script>
</head>
<body>
<h1>${title}</h1>
${content}
<p id="message" role="status"></p>
</body>
</html>`;
	return new Response(html, {
		status,
		headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" },
	});
}

function file(text: string, type: string): Response {
	return new Response(text, { headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });
}

function signInPage(): Response {
	return page(
		"Sign in",
		`<form>
<label>Email <input name="email" type="email" autocomplete="username" required></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button value="signIn">Sign in</button>
</form>
<details>
<summary>I have no account yet</summary>
<form>
<label>Name <input name="name" autocomplete="name" maxlength="80" required></label>
<label>Email <input name="email" type="email" autocomplete="username" required></label>
<label>Password, at least 12 characters <input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
<button value="signUp">Create account</button>
</form>
</details>`,
	);
}

const START_AGAIN = "<p>Please go back to your AI app and connect again.</p>";

async function chooseCompanyPage(auth: Auth, db: D1Database, headers: Headers): Promise<Response> {
	const session = await auth.api.getSession({ headers });
	if (!session) {
		return page("You are not signed in", START_AGAIN, 401);
	}
	const choices = (await listCompanies(db, session.user.id)).map(
		({ id, name, role }) =>
			`<label><input type="radio" name="company" value="${escape(id)}" required> ${escape(name)} (${role})</label>`,
	);
	return page(
		"Choose a company",
		`<p>The app will work with this company only. To use another one, connect again.</p>
<form>
${choices.join("\n")}
<button value="chooseCompany">Continue</button>
</form>`,
	);
}

async function invitationsPage(auth: Auth, db: D1Database, headers: Headers): Promise<Response> {
	const session = await auth.api.getSession({ headers });
	if (!session) {
		return signInPage();
	}
	const { email, emailVerified } = session.user;
	// Says nothing about invitations, because the address may be somebody else's.
	if (!emailVerified) {
		return page(
			"Your email address is not verified",
			`<p>You are signed in as <strong>${escape(email)}</strong>. You can accept invitations once this address is verified. Please ask Stockroom.</p>`,
			403,
		);
	}
	const forms = (await listInvitations(db, email)).map(
		({ id, company, role }) => `<form>
<p><strong>${escape(company)}</strong> invites you as ${role}.</p>
<input type="hidden" name="invitation" value="${escape(id)}">
<button value="acceptInvitation">Accept</button>
</form>`,
	);
	return page(
		"Your invitations",
		`<p>You are signed in as <strong>${escape(email)}</strong>.</p>
${forms.join("\n") || "<p>You have no open invitations.</p>"}`,
	);
}

async function consentPage(auth: Auth, db: D1Database, request: Request): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	const query = new URL(request.url).searchParams;
	const { secret } = await auth.$context;
	// Checks our signature on the address, so the page shows the real request.
	if (!session || !(await verifyOAuthQueryParams(query.toString(), secret))) {
		return page("This request is not valid", START_AGAIN, 400);
	}
	const app = knownAppName(query.get("client_id") ?? "");
	const orgId = session.session.activeOrganizationId;
	const company = (await listCompanies(db, session.user.id)).find(({ id }) => id === orgId);
	if (!app || !company || !(await getRole(db, company.id, session.user.id))) {
		return page("This request is not valid", START_AGAIN, 400);
	}
	const returnsTo = new URL(query.get("redirect_uri") ?? "").host;
	return page(
		`Allow ${app}?`,
		`<p>You are signed in as <strong>${escape(session.user.email)}</strong>.</p>
<p>${app} will be able to read the sales data of <strong>${escape(company.name)}</strong> and add new orders to it, and, if you are an admin, to change its settings, its policies and its members, until you disconnect it.</p>
<p>After this, your browser returns to <strong>${escape(returnsTo)}</strong>.</p>
<form>
<button value="allow">Allow</button>
<button value="deny">Don't allow</button>
</form>`,
	);
}

// Returns null when the address is not one of the pages.
export async function servePage(
	auth: Auth,
	db: D1Database,
	request: Request,
): Promise<Response | null> {
	if (request.method !== "GET") {
		return null;
	}
	switch (new URL(request.url).pathname) {
		case "/sign-in":
			return signInPage();
		case "/choose-company":
			return chooseCompanyPage(auth, db, request.headers);
		case "/invitations":
			return invitationsPage(auth, db, request.headers);
		case "/consent":
			return consentPage(auth, db, request);
		case "/browser.js":
			return file(script, "text/javascript");
		case "/browser.css":
			return file(style, "text/css");
		default:
			return null;
	}
}
