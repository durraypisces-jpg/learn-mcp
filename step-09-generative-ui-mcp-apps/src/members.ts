import { z } from "zod";
import type { Auth } from "./auth.ts";
import { roleSchema } from "./companies.ts";
import type { Role } from "./companies.ts";
import type { Caller } from "./tenant-context.ts";

// Adds and removes people of the caller's own company, and nothing else does.
// Better Auth's own addresses for this are closed (see auth.ts), and they need a
// signed-in browser anyway, while a tool has only the app's token. So the tool checks that the caller is an admin, and this file writes.
// The company always comes from the caller, never from a tool's input.

const INVITATION_DAYS = 2;
const MOST_OPEN_INVITATIONS = 50;

export const emailSchema = z
	.email()
	.max(254)
	.transform((email) => email.toLowerCase());

const personSchema = z.object({ userId: z.string(), name: z.string(), role: roleSchema });

async function findMember(db: D1Database, orgId: string, email: string) {
	const row = await db
		.prepare(
			`select member."userId" as userId, user.name, member.role from member
			 join user on user.id = member."userId"
			 where member."organizationId" = ? and lower(user.email) = ?`,
		)
		.bind(orgId, email)
		.first();
	return row && personSchema.parse(row);
}

// Takes back the open invitations of this company for one address.
function cancelInvitations(db: D1Database, orgId: string, email: string): D1PreparedStatement {
	return db
		.prepare(
			`update invitation set status = 'canceled'
			 where "organizationId" = ? and lower(email) = ? and status = 'pending'`,
		)
		.bind(orgId, email);
}

export async function inviteMember(
	auth: Auth,
	db: D1Database,
	{ orgId, userId }: Caller,
	email: string,
	role: Role,
): Promise<{ expiresAt: string } | { problem: string }> {
	if (await findMember(db, orgId, email)) {
		return { problem: `${email} is a member of this company already. Nobody was invited.` };
	}
	const open = await db
		.prepare(
			`select count(*) as open from invitation
			 where "organizationId" = ? and status = 'pending' and lower(email) <> ? and "expiresAt" > ?`,
		)
		.bind(orgId, email, new Date().toISOString())
		.first("open");
	if (Number(open) >= MOST_OPEN_INVITATIONS) {
		return {
			problem: `This company has ${MOST_OPEN_INVITATIONS} open invitations, which is the most at one time. Nobody was invited. Tell the user to try again when some are accepted or have run out.`,
		};
	}
	// Only the newest invitation counts, so an old one can't bring back an old role.
	await cancelInvitations(db, orgId, email).run();
	const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
	const { adapter } = await auth.$context;
	await adapter.create({
		model: "invitation",
		data: {
			organizationId: orgId,
			inviterId: userId,
			email,
			role,
			status: "pending",
			expiresAt,
			createdAt: new Date(),
		},
	});
	return { expiresAt: expiresAt.toISOString() };
}

export async function removeMember(
	db: D1Database,
	{ orgId }: Caller,
	email: string,
): Promise<{ name: string } | { problem: string }> {
	const person = await findMember(db, orgId, email);
	if (!person) {
		// The same answer for a stranger and for a member of another company.
		return {
			problem: `Nobody in this company has the email ${email}. Nobody was removed. Use list_company_members to find the right person, and ask the user if you are not sure.`,
		};
	}
	// Better Auth's adapter can't delete under a condition. This is one statement,
	// so two admins who remove each other at the same moment can't both succeed.
	const removal = db
		.prepare(
			`delete from member where "organizationId" = ?1 and "userId" = ?2 and (
				role <> 'admin'
				or (select count(*) from member where "organizationId" = ?1 and role = 'admin') > 1
			)`,
		)
		.bind(orgId, person.userId);
	// Open invitations are doors too: the ones for this person, and the ones that
	// this person made for others. They close only if the person is really gone.
	const isGone = `not exists (select 1 from member where "organizationId" = ?1 and "userId" = ?2)`;
	const closing = db
		.prepare(
			`update invitation set status = 'canceled'
			 where "organizationId" = ?1 and status = 'pending' and ("inviterId" = ?2 or lower(email) = ?3) and ${isGone}`,
		)
		.bind(orgId, person.userId, email);
	// A batch does both or nothing.
	const [removed] = await db.batch([removal, closing]);
	if (removed?.meta.changes !== 1) {
		return {
			problem: `${person.name} is the only admin of this company, so nobody was removed. Without an admin, nobody could manage the company. Tell the user to invite another admin first.`,
		};
	}
	return { name: person.name };
}

const openInvitationSchema = z.object({ id: z.string(), company: z.string(), role: roleSchema });

// For the page where an invited person says yes.
export async function listInvitations(db: D1Database, email: string) {
	const { results } = await db
		.prepare(
			`select invitation.id, organization.name as company, invitation.role from invitation
			 join organization on organization.id = invitation."organizationId"
			 where lower(invitation.email) = ? and invitation.status = 'pending' and invitation."expiresAt" > ?
			 order by organization.name`,
		)
		.bind(email.toLowerCase(), new Date().toISOString())
		.all();
	return z.array(openInvitationSchema).parse(results);
}
