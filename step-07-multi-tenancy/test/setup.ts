import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, vi } from "vite-plus/test";
import { appDocument } from "./sign-in.ts";

// The same tables as the real database, in an empty one that only tests use.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

// Tests never call the internet. The apps' documents are copies of the real
// ones, and any other address fails.
beforeEach(() => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const document = appDocument(new Request(input).url);
		return document ? Response.json(document) : new Response("Not found", { status: 404 });
	});
});
