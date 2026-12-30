import { once } from "node:events";
import { createServer } from "node:net";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Asks the computer for a free port, so two test runs never meet.
async function freePort(): Promise<number> {
	const server = createServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	server.close();
	await once(server, "close");
	if (address === null || typeof address === "string") {
		throw new Error("This computer gave no free port for the test database");
	}
	return address.port;
}

// The tests' own Postgres, which test/postgres.ts starts and stops. It is set
// here and never read from .dev.vars, so the tests can't reach Neon.
const testDatabaseUrl = `postgresql://postgres:only-for-the-tests@127.0.0.1:${await freePort()}/postgres`;
process.env["TEST_DATABASE_URL"] = testDatabaseUrl;

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					BETTER_AUTH_SECRET: "only-for-the-tests-0123456789-abcdefghij",
					DATABASE_URL: testDatabaseUrl,
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
				},
			},
		})),
	],
	test: { globalSetup: ["./test/postgres.ts"], setupFiles: ["./test/setup.ts"] },
});
