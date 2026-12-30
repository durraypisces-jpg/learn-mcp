// Checks a real Neon branch: npm run db:check
// It asks what the server's login may do, and whether anything could get past
// row-level security. It only reads. Like db:migrate, it can take another file
// with a connection string.
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { CONNECTOR_ROLE, findRoleProblems } from "./connector-role.ts";
import { findHoles } from "./row-security.ts";

try {
	const url = await readConnectionString(process.argv[2] ?? ".env.owner-dev");
	const problems = await withDatabase(url, async (client) => [
		...(await findRoleProblems(client)),
		...(await findHoles(client)),
	]);
	if (problems.length > 0) {
		throw new Error(["This database is not as planned:", ...problems].join("\n"));
	}
	console.log(
		`${CONNECTOR_ROLE} has exactly the planned rights, and can't skip row-level security.`,
	);
	console.log("Every sales table is under the rule of its own company.");
} catch (error) {
	console.error(error instanceof Error ? error.message : "The check failed.");
	process.exit(1);
}
