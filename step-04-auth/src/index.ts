import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, isOpenAuthPath, NOTES_SCOPE } from "./auth.ts";
import { identify, identitySchema } from "./identity.ts";
import { servePage } from "./pages.ts";
import { createServer } from "./server.ts";

const auth = createAuth(env.AUTH_DB, env.BETTER_AUTH_URL, env.BETTER_AUTH_SECRET);

// Created once, when the Worker starts. It is safe to share because it holds
// no request data: it calls createServer again for every request, with the
// identity of that request's caller.
// notify reaches only the apps that hold a subscriptions/listen stream open on
// this same handler. An app without one sees the change at its next list request.
const mcpHandler = createMcpHandler(
	({ authInfo }) => {
		// Fails when there is no signed-in user, so no server is ever built without one.
		const identity = identitySchema.parse(authInfo?.extra?.["identity"]);
		return createServer(identity, () => mcpHandler.notify.resourcesChanged());
	},
	{ route: "/mcp" },
);

// Without a valid token for this server, the caller gets a 401 that says where
// to sign in, and the MCP handler never sees the request.
const protectedMcp = requireMcpAuth(
	auth,
	async (request, claims) => {
		const identity = await identify(env.AUTH_DB, claims);
		if (!identity) {
			return Response.json(
				{ error: "You are no longer a member of this company. Ask its admin, or connect again." },
				{ status: 403 },
			);
		}
		return mcpHandler.fetch(request, {
			authInfo: {
				token: request.headers.get("Authorization")?.split(" ")[1] ?? "",
				clientId: String(claims["azp"]),
				scopes: String(claims["scope"]).split(" "),
				extra: { identity },
			},
		});
	},
	{ resource: `${env.BETTER_AUTH_URL}/mcp`, requiredScopes: [NOTES_SCOPE] },
);

export default {
	async fetch(request) {
		// Without its own secret key the server could not sign or check anything safely, so it stays closed.
		if (!env.BETTER_AUTH_SECRET) {
			return new Response("This server is not set up yet.", { status: 503 });
		}
		const { pathname } = new URL(request.url);
		if (pathname === "/mcp") {
			return protectedMcp(request);
		}
		if (isOpenAuthPath(pathname)) {
			return auth.handler(request);
		}
		const page = await servePage(auth, env.AUTH_DB, request);
		return page ?? new Response("Not Found", { status: 404 });
	},
} satisfies ExportedHandler;
