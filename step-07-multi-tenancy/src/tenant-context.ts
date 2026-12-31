import { z } from "zod";
import { COMPANY_CLAIM } from "./auth.ts";
import { roleSchema } from "./companies.ts";

export const tierSchema = z.enum(["shared", "enterprise"]);

// The name of the binding that leads to the shared database.
export const SHARED_DATABASE = "HYPERDRIVE";

// Who is asking, and for which company. It is made once for each request, and
// every tool, resource and prompt gets it from here. No tool has an input for it.
export const tenantContextSchema = z.object({
	orgId: z.string().min(1),
	userId: z.string().min(1),
	role: roleSchema,
	tier: tierSchema,
	// Only the router in sales-database.ts uses the tier and this name.
	databaseBinding: z.string().min(1),
});
export type TenantContext = z.infer<typeof tenantContextSchema>;

// What the tools see of it. They work the same way for every tier.
export type Caller = Omit<TenantContext, "tier" | "databaseBinding">;

const claimsSchema = z.object({ sub: z.string(), [COMPANY_CLAIM]: z.string() });

// The user and the company come from the token, whose signature is already
// checked. The role and the tier can change while a token is still valid, so
// both are looked up on every request. Null means: not a member (any more), or
// a company without a tier. We never guess a tier, because a wrong guess would
// open the wrong database.
export async function resolveTenant(
	db: D1Database,
	claims: unknown,
): Promise<TenantContext | null> {
	const parsed = claimsSchema.safeParse(claims);
	if (!parsed.success) {
		return null;
	}
	const userId = parsed.data.sub;
	const orgId = parsed.data[COMPANY_CLAIM];
	const found = await db
		.prepare(
			`select member.role, tenants.tier, tenants.database_binding as databaseBinding from member
			 join tenants on tenants.org_id = member."organizationId"
			 where member."organizationId" = ? and member."userId" = ?`,
		)
		.bind(orgId, userId)
		.first();
	return found && tenantContextSchema.parse({ ...found, orgId, userId });
}

// Encoding each part keeps ":" for us alone, so ("a:b") and ("a", "b") are two
// different names, and no value can pretend to be another company.
function join(parts: Array<string>): string {
	if (parts.includes("")) {
		throw new Error("A tenant name can't have an empty part");
	}
	return parts.map((part) => encodeURIComponent(part)).join(":");
}

// The name of an entry in Workers KV, such as org:123:settings.
export function tenantKey(
	{ orgId }: Pick<TenantContext, "orgId">,
	...parts: [string, ...Array<string>]
): string {
	return join(["org", orgId, ...parts]);
}

// The name of one person's Durable Object in one company (from step 11 on).
export function tenantObjectName({
	orgId,
	userId,
}: Pick<TenantContext, "orgId" | "userId">): string {
	return join(["org", orgId, "user", userId]);
}

// Travels with every queue message, Workflow run, task and event (from step 12
// on). It has no role and no tier on purpose: work can run hours later, so the
// handler must look both up again.
export const tenantEnvelopeSchema = z.strictObject({
	orgId: z.string().min(1),
	userId: z.string().min(1),
	requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function toEnvelope(
	{ orgId, userId }: Pick<TenantContext, "orgId" | "userId">,
	requestId: string,
): TenantEnvelope {
	return tenantEnvelopeSchema.parse({ orgId, userId, requestId });
}
