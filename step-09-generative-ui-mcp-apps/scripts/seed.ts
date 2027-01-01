// Copies the demo company's sales into your own company, so that your signed-in
// account sees them: npm run db:seed -- <your company's ID>
// Like db:migrate, it can take another file with a connection string at the end.
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { copyDemo } from "./copy-demo.ts";

try {
	const orgId = process.argv[2];
	if (!orgId) {
		throw new Error("Give your company's ID: npm run db:seed -- <company ID>");
	}
	const url = await readConnectionString(process.argv[3] ?? ".env.owner-dev");
	await withDatabase(url, async (client) => copyDemo(client, orgId, " (test)"));
	console.log(
		`Company ${orgId} now has its own copy of the demo sales. Each customer has (test) behind the name.`,
	);
} catch (error) {
	console.error(error instanceof Error ? error.message : "The copy failed.");
	process.exit(1);
}
