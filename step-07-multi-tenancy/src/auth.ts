import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError, betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { z } from "zod";
import { createPersonalCompany, getRole, listCompanies } from "./companies.ts";
import { fetchKnownApp, knownAppName } from "./known-apps.ts";

const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

// The one permission that an app asks for: to use the tools as the user. The
// consent page says what that includes, and the role limits it.
export const SALES_SCOPE = "sales";
// The token's own field for the company that the user chose when connecting.
export const COMPANY_CLAIM = "https://stockroom.example/company";

const chosenCompany = z.object({ activeOrganizationId: z.string().nullish() });

// Better Auth comes with many more addresses than we use. Some would tell any
// member their colleagues' email addresses, which only an admin may see here.
// So only the ones on this list are open, and a new one is a decision.
const OPEN_AUTH_PATHS = new Set(
	[
		"/sign-up/email",
		"/sign-in/email",
		"/sign-out",
		"/oauth2/authorize",
		"/oauth2/continue",
		"/oauth2/consent",
		"/oauth2/token",
		"/oauth2/revoke",
		"/jwks",
		"/error",
		"/organization/set-active",
		// Only for the signed-in person with the invited and verified email address.
		"/organization/accept-invitation",
		// Better Auth's own addresses to invite and remove people stay closed. They
		// would go around the rules in members.ts, so only our tools do that.
	].map((path) => `/api/auth${path}`),
);

export function isOpenAuthPath(pathname: string): boolean {
	return pathname.startsWith("/.well-known/") || OPEN_AUTH_PATHS.has(pathname);
}

function activeCompany(session: object): string | undefined {
	return chosenCompany.parse(session).activeOrganizationId ?? undefined;
}

export function createAuth(db: D1Database, baseURL: string, secret: string) {
	return betterAuth({
		appName: "Stockroom Sales",
		baseURL,
		secret,
		database: db,
		telemetry: { enabled: false },

		// Better Auth stores a scrypt hash of each password, never the password.
		emailAndPassword: { enabled: true, minPasswordLength: 12 },

		// Counted in the database, because a Worker has many copies and each copy's
		// memory would count alone. This slows down guessing passwords.
		rateLimit: { enabled: true, storage: "database" },
		advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

		databaseHooks: {
			session: {
				create: {
					// Runs at each sign-in. The first one creates the person's own company.
					// With several companies nothing is chosen yet: the person must do it.
					before: async (session) => {
						const companies = await listCompanies(db, session.userId);
						const only =
							companies.length === 0
								? await createPersonalCompany(db, session.userId)
								: companies.length === 1
									? companies[0]?.id
									: undefined;
						return { data: { ...session, activeOrganizationId: only } };
					},
				},
			},
		},

		// This route would hand out session tokens signed with the same key as the
		// access tokens, so it is switched off, as Better Auth's MCP guide asks.
		disabledPaths: ["/token"],

		plugins: [
			jwt({ disableSettingJwtHeader: true }),
			organization({
				creatorRole: "admin",
				allowUserToCreateOrganization: false,
				disableOrganizationDeletion: true,
				// Until emails are verified, an invitation can't be accepted, so nobody
				// enters a company by signing up with somebody else's address.
				requireEmailVerificationOnInvitation: true,
			}),
			mcp({
				loginPage: "/sign-in",
				consentPage: "/consent",
				resource: `${baseURL}/mcp`,
				scopes: [SALES_SCOPE, "offline_access"],
				grantTypes: ["authorization_code", "refresh_token"],
				accessTokenExpiresIn: 10 * MINUTE,
				refreshTokenExpiresIn: 7 * DAY,
				// Claude asks for the tokens of all its users from a few shared addresses, so
				// the usual 20 a minute for one address would lock out honest people.
				// Codes and refresh tokens are far too long to guess.
				rateLimit: { token: { window: MINUTE, max: 300 } },
				// People may not register apps of their own. See known-apps.ts.
				clientPrivileges: async () => false,
				postLogin: {
					page: "/choose-company",
					shouldRedirect: async ({ user, session, isContinuation }) => {
						const companies = await listCompanies(db, user.id);
						const chosen = companies.some(({ id }) => id === activeCompany(session));
						return !chosen || (!isContinuation && companies.length > 1);
					},
					// Consent is stored for each company, so a yes for one is no yes for another.
					consentReferenceId: ({ session }) => {
						const company = activeCompany(session);
						if (!company) {
							throw new APIError("FORBIDDEN", { message: "Choose a company first." });
						}
						return company;
					},
				},
				// Runs for a new token and at each refresh, so a removed person gets neither.
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user || !referenceId || !(await getRole(db, referenceId, user.id))) {
						throw new APIError("FORBIDDEN", { message: "You are not a member of this company." });
					}
					return { [COMPANY_CLAIM]: referenceId };
				},
			}),
			cimd({
				metadataProfile: "mcp-2026-07-28",
				fetchClientMetadataResource: fetchKnownApp,
				isMetadataDocumentUrlAllowed: (url) => knownAppName(url) !== undefined,
			}),
		],
	} satisfies BetterAuthOptions);
}

export type Auth = ReturnType<typeof createAuth>;
