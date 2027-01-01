import { env, exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { COMPANY_CLAIM } from "../src/auth.ts";
import {
	resolveTenant,
	tenantEnvelopeSchema,
	tenantKey,
	tenantObjectName,
	toEnvelope,
} from "../src/tenant-context.ts";
import { addMember, connectNewPerson, connectTo, mcpRequest, removeMember } from "./sign-in.ts";
import type { Person } from "./sign-in.ts";

const claimsOf = ({ userId, orgId }: Pick<Person, "userId" | "orgId">) => ({
	sub: userId,
	[COMPANY_CLAIM]: orgId,
});

async function callMembers(token: string): Promise<{ status: number; text: string }> {
	const request = mcpRequest(token, "tools/call", { name: "list_company_members", arguments: {} });
	const response = await exports.default.fetch(request);
	return { status: response.status, text: await response.text() };
}

it("knows the company, person, role and tier of a new person", async () => {
	const person = await connectNewPerson("context@example.com");
	expect(await resolveTenant(env.AUTH_DB, claimsOf(person))).toEqual({
		orgId: person.orgId,
		userId: person.userId,
		role: "admin",
		tier: "shared",
		databaseBinding: "HYPERDRIVE",
	});
});

it("sees an upgrade at the next request, with the same token", async () => {
	const person = await connectNewPerson("upgrade@example.com");
	await env.AUTH_DB.prepare(
		"update tenants set tier = 'enterprise', database_binding = 'HYPERDRIVE_RETAILER' where org_id = ?",
	)
		.bind(person.orgId)
		.run();
	expect(await resolveTenant(env.AUTH_DB, claimsOf(person))).toMatchObject({
		tier: "enterprise",
		databaseBinding: "HYPERDRIVE_RETAILER",
	});
});

it("refuses a tier and a database that don't fit together", async () => {
	const { orgId } = await connectNewPerson("mismatch@example.com");
	for (const change of ["tier = 'enterprise'", "database_binding = 'OTHER'", "tier = 'gold'"]) {
		const update = env.AUTH_DB.prepare(`update tenants set ${change} where org_id = ?`).bind(orgId);
		await expect(update.run()).rejects.toThrow("CHECK");
	}
});

it("refuses a company without a tier, instead of guessing the shared one", async () => {
	const person = await connectNewPerson("no-tier@example.com");
	await env.AUTH_DB.prepare("delete from tenants where org_id = ?").bind(person.orgId).run();
	expect(await resolveTenant(env.AUTH_DB, claimsOf(person))).toBeNull();
	expect((await callMembers(person.access)).status).toBe(403);
});

it("makes no context for a stranger or for claims that miss a part", async () => {
	const owner = await connectNewPerson("context-owner@example.com");
	const stranger = await connectNewPerson("context-stranger@example.com");
	const mixed = claimsOf({ userId: stranger.userId, orgId: owner.orgId });
	expect(await resolveTenant(env.AUTH_DB, mixed)).toBeNull();
	expect(await resolveTenant(env.AUTH_DB, { sub: owner.userId })).toBeNull();
	expect(await resolveTenant(env.AUTH_DB, {})).toBeNull();
});

it("stops a demoted admin, and then a removed member, with the same token", async () => {
	const owner = await connectNewPerson("context-boss@example.com");
	const guest = await connectNewPerson("context-guest@example.com");
	await addMember(owner.orgId, guest.userId, "admin");
	const { access } = await connectTo(guest.browser, owner.orgId);
	expect((await callMembers(access)).text).toContain("context-boss@example.com");

	await env.AUTH_DB.prepare(
		`update member set role = 'member' where "organizationId" = ? and "userId" = ?`,
	)
		.bind(owner.orgId, guest.userId)
		.run();
	expect((await callMembers(access)).text).toContain("403 Forbidden");

	await removeMember(owner.orgId, guest.userId);
	expect((await callMembers(access)).status).toBe(403);
});

// Every name of an input at any depth, such as customer or lines.product.
function inputNames(schema: unknown): Array<string> {
	if (typeof schema !== "object" || schema === null) {
		return [];
	}
	return Object.entries(schema).flatMap(([key, value]) => [
		...(key === "properties" ? Object.keys(z.object({}).loose().parse(value)) : []),
		...inputNames(value),
	]);
}

it("has no tool that takes a company, a user ID or a tier", async () => {
	const { access } = await connectNewPerson("inputs@example.com");
	const text = await (await exports.default.fetch(mcpRequest(access, "tools/list"))).text();
	const json = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "");
	const { result } = z
		.object({
			result: z.object({
				tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown() })),
			}),
		})
		.parse(JSON.parse(json));
	// Only invite_member has a role: the one for the new person, not the caller's own.
	const withRole = result.tools.filter((tool) => inputNames(tool.inputSchema).includes("role"));
	expect(withRole.map((tool) => tool.name)).toEqual(["invite_member"]);
	const names = result.tools.flatMap(({ inputSchema }) => inputNames(inputSchema));
	// Proves that the search looks inside the schemas, also below the first level.
	expect(names).toEqual(expect.arrayContaining(["customer", "quantity"]));
	expect(names.filter((name) => /org|company|tenant|user|member|tier/i.test(name))).toEqual([]);
});

const sara = { orgId: "org-a", userId: "user-1" };

it("starts every key with the company", () => {
	expect(tenantKey(sara, "settings")).toBe("org:org-a:settings");
	expect(tenantKey({ orgId: "org-b" }, "settings")).not.toBe(tenantKey(sara, "settings"));
	expect(tenantObjectName(sara)).toBe("org:org-a:user:user-1");
	expect(tenantObjectName({ ...sara, orgId: "org-b" })).not.toBe(tenantObjectName(sara));
});

it("never makes the same key from different parts", () => {
	expect(tenantKey(sara, "a:b")).not.toBe(tenantKey(sara, "a", "b"));
	expect(tenantKey({ orgId: "org-a:x" }, "y")).not.toBe(tenantKey(sara, "x", "y"));
	expect(() => tenantKey(sara, "")).toThrow("empty");
	expect(() => tenantKey({ orgId: "" }, "settings")).toThrow("empty");
});

it("carries only the company, the user and the request in an envelope", () => {
	const envelope = toEnvelope({ ...sara }, "request-1");
	expect(envelope).toEqual({ ...sara, requestId: "request-1" });
	expect(tenantEnvelopeSchema.safeParse({ ...envelope, role: "admin" }).success).toBe(false);
	expect(tenantEnvelopeSchema.safeParse({ orgId: "org-a", userId: "user-1" }).success).toBe(false);
});
