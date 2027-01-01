import { z } from "zod";

// Better Auth's organization plugin owns these tables. A company is one of its
// organizations, and a member row says who works there and with which role.
export const roleSchema = z.enum(["admin", "member"]);
export type Role = z.infer<typeof roleSchema>;

export const companySchema = z.object({ id: z.string(), name: z.string(), role: roleSchema });
export type Company = z.infer<typeof companySchema>;

// Always reads the database, never a copy, so a removed or demoted person loses
// the right on the very next request.
export async function getRole(db: D1Database, orgId: string, userId: string): Promise<Role | null> {
	const role: unknown = await db
		.prepare(`select role from member where "organizationId" = ? and "userId" = ?`)
		.bind(orgId, userId)
		.first("role");
	return role === null ? null : roleSchema.parse(role);
}

export async function listCompanies(db: D1Database, userId: string): Promise<Array<Company>> {
	const { results } = await db
		.prepare(
			`select organization.id, organization.name, member.role from member
			 join organization on organization.id = member."organizationId"
			 where member."userId" = ? order by organization.name`,
		)
		.bind(userId)
		.all();
	return z.array(companySchema).parse(results);
}

export const memberSchema = z.object({ name: z.string(), email: z.string(), role: roleSchema });
export type Member = z.infer<typeof memberSchema>;

export async function listMembers(db: D1Database, orgId: string): Promise<Array<Member>> {
	const { results } = await db
		.prepare(
			`select user.name, user.email, member.role from member
			 join user on user.id = member."userId"
			 where member."organizationId" = ? order by user.name`,
		)
		.bind(orgId)
		.all();
	return z.array(memberSchema).parse(results);
}

// Every person starts in an own, empty company. The email address never decides
// the company, because nobody has checked yet that the address is theirs.
export async function createPersonalCompany(db: D1Database, userId: string): Promise<string> {
	const user = z
		.object({ name: z.string() })
		.parse(await db.prepare("select name from user where id = ?").bind(userId).first());
	const orgId = crypto.randomUUID();
	const now = new Date().toISOString();
	// A batch saves all rows or none, so no company is left without its admin or its tier.
	await db.batch([
		db
			.prepare(`insert into organization (id, name, slug, "createdAt") values (?, ?, ?, ?)`)
			.bind(orgId, `${user.name}'s company`, orgId, now),
		// Every company starts in the shared tables.
		db.prepare(`insert into tenants (org_id) values (?)`).bind(orgId),
		db
			.prepare(
				`insert into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, 'admin', ?)`,
			)
			.bind(crypto.randomUUID(), orgId, userId, now),
	]);
	return orgId;
}
