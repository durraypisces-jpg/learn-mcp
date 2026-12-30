import { z } from "zod";
import { COMPANY_CLAIM } from "./auth.ts";
import { getRole, roleSchema } from "./companies.ts";

// Who is calling, as the tools see it.
export const identitySchema = z.object({
	userId: z.string(),
	orgId: z.string(),
	role: roleSchema,
});
export type Identity = z.infer<typeof identitySchema>;

const claimsSchema = z.object({ sub: z.string(), [COMPANY_CLAIM]: z.string() });

// The user and the company come from the token, whose signature is already
// checked. The role is not in the token: it could be out of date there, so it
// is looked up on every request. No role means no longer a member.
export async function identify(db: D1Database, claims: unknown): Promise<Identity | null> {
	const parsed = claimsSchema.safeParse(claims);
	if (!parsed.success) {
		return null;
	}
	const userId = parsed.data.sub;
	const orgId = parsed.data[COMPANY_CLAIM];
	const role = await getRole(db, orgId, userId);
	return role && { userId, orgId, role };
}
