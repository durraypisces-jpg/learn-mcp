import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { adminsOnly, answer, failure, READS, UNAVAILABLE } from "./answers.ts";
import type { Auth } from "./auth.ts";
import {
	companySchema,
	listCompanies,
	listMembers,
	memberSchema,
	roleSchema,
} from "./companies.ts";
import { emailSchema, inviteMember, removeMember } from "./members.ts";
import type { AskSales } from "./sales-database.ts";
import {
	changeSettings,
	forgetSettings,
	settingsChangeSchema,
	settingsSchema,
	showSettings,
} from "./settings.ts";
import type { Settings } from "./settings.ts";
import type { Caller } from "./tenant-context.ts";

function describe(settings: Settings): string {
	return [
		`currency: ${settings.currency}`,
		`financial year starts in month: ${settings.fiscal_year_start_month}`,
		`sales threshold: ${settings.sales_threshold ?? "none"}`,
	].join("\n");
}

// The tools about the company itself: its settings and its people.
export function registerCompanyTools(
	server: McpServer,
	caller: Caller,
	fromSales: AskSales,
	auth: Auth,
): void {
	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List the companies that the signed-in user works for, with their role in each, and which one this connection is for. Use it when the user asks which company they are in, or wants to work with another one. No tool can switch the company: for another one, the user disconnects and connects this server again, and chooses it while signing in.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				companies: z.array(companySchema.omit({ id: true }).extend({ connected: z.boolean() })),
			}),
			annotations: READS,
		},
		async () => {
			const companies = (await listCompanies(env.AUTH_DB, caller.userId)).map(
				({ id, name, role }) => ({ name, role, connected: id === caller.orgId }),
			);
			const list = companies.map(
				({ name, role, connected }) =>
					`${name} (${role})${connected ? ", this connection is for it" : ""}`,
			);
			return answer(
				[
					...list,
					"To work with another company, the user disconnects this server in their AI app, connects it again, and chooses the company while signing in.",
				].join("\n"),
				{ companies },
			);
		},
	);

	server.registerTool(
		"get_company_settings",
		{
			title: "Show company settings",
			description:
				"Show the company's settings: its currency, the month in which its financial year starts, and the amount from which an order counts as a large sale. Use it before you answer a question about a financial year or about large sales. Just after a change it can show the old values for a few minutes.",
			inputSchema: z.object({}),
			outputSchema: settingsSchema,
			annotations: READS,
		},
		async () => {
			const settings = await showSettings(env.SETTINGS_CACHE, caller, fromSales);
			return settings ? answer(describe(settings), settings) : failure(UNAVAILABLE);
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Change company settings",
			description:
				"Change one or more of the company's settings, for everybody in the company. Use it only when the user clearly asks for the change, and give only the settings that they named. Only a company admin may use it. The currency can't change once the company has products or orders.",
			inputSchema: settingsChangeSchema,
			outputSchema: settingsSchema,
			// It replaces the old values, and doing it twice changes nothing more.
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (change) => {
			if (caller.role !== "admin") {
				return adminsOnly("change its settings");
			}
			const changed = await fromSales(async (db) => changeSettings(db, change), "write");
			if (!changed) {
				return failure(
					"The database didn't answer, so the settings may or may not be changed. Check them with get_company_settings in a few minutes.",
				);
			}
			if ("problem" in changed) {
				return failure(changed.problem);
			}
			await forgetSettings(env.SETTINGS_CACHE, caller);
			return answer(`The settings are saved.\n${describe(changed)}`, changed);
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the people in the user's own company, with each one's name, email and role (admin or member). Use it when the user asks who works in the company or who has access. Only a company admin may use it. For the company's customers, use get_sales_summary.",
			inputSchema: z.object({}),
			outputSchema: z.object({ members: z.array(memberSchema) }),
			annotations: READS,
		},
		async () => {
			if (caller.role !== "admin") {
				return adminsOnly("list its members");
			}
			const members = await listMembers(env.AUTH_DB, caller.orgId);
			const people = members.map(({ name, email, role }) => `${name} (${email}): ${role}`);
			return answer(people.join("\n"), { members });
		},
	);

	server.registerTool(
		"invite_member",
		{
			title: "Invite a member",
			description:
				"Invite a person by email to the user's own company. Use it only when the user clearly asks for it. Only a company admin may use it. The person becomes a member only after they accept on the server's page. The server sends no email, so tell the user to send the person the link from the answer. Give the role admin only when the user says so, because an admin can change settings and remove people.",
			inputSchema: z.object({
				email: emailSchema.describe("The person's email address, exactly as the user gave it"),
				role: roleSchema
					.default("member")
					.describe("member for normal work, or admin to manage the company too"),
			}),
			outputSchema: z.object({
				email: z.string(),
				role: roleSchema,
				link: z.string(),
				expires_at: z.string(),
			}),
			// Inviting again replaces the old invitation, and removes nobody.
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ email, role }) => {
			if (caller.role !== "admin") {
				return adminsOnly("invite people");
			}
			const invited = await inviteMember(auth, env.AUTH_DB, caller, email, role);
			if ("problem" in invited) {
				return failure(invited.problem);
			}
			const link = `${env.BETTER_AUTH_URL}/invitations`;
			return answer(
				`${email} is invited as ${role}, until ${invited.expiresAt}. No email was sent. Tell the user to send the person this link: ${link}. There the person signs in with exactly this email address, which must be verified, and accepts.`,
				{ email, role, link, expires_at: invited.expiresAt },
			);
		},
	);

	server.registerTool(
		"remove_member",
		{
			title: "Remove a member",
			description:
				"Remove a person from the user's own company. They lose access at their next request, also in apps that are still connected. Use it only when the user clearly asks for it. Only a company admin may use it. People can have the same name, so find the email with list_company_members first, and ask the user which person they mean if more than one fits. The company's only admin can't be removed.",
			inputSchema: z.object({
				email: emailSchema.describe("The email address of the member to remove"),
			}),
			outputSchema: z.object({ removed: z.string(), name: z.string() }),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ email }) => {
			if (caller.role !== "admin") {
				return adminsOnly("remove people");
			}
			const removed = await removeMember(env.AUTH_DB, caller, email);
			if ("problem" in removed) {
				return failure(removed.problem);
			}
			return answer(
				`${removed.name} (${email}) is no longer in this company, and their next request will be refused. Orders that they made stay.`,
				{ removed: email, name: removed.name },
			);
		},
	);
}
