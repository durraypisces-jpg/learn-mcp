// Gives the server's login a new random password. Nobody has to see or type it.
//   npm run db:password           the practice branch step-06-dev. The connection
//                                 string goes into .env, where cf dev reads it.
//   npm run db:password -- live   the live branch step-06. The request for
//                                 Hyperdrive goes into hyperdrive.json.
// Git ignores both files. Running this again replaces the password, so on the live
// branch the server can't sign in until Hyperdrive has the new one too.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { CONNECTOR_ROLE, setConnectorPassword } from "./connector-role.ts";

const LOCAL_NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

async function saveForLocalServer(url: URL): Promise<string> {
	const old = await readFile(".env", "utf8").catch(() => "");
	const others = old
		.split(/\r?\n/)
		.filter((line) => line !== "" && !line.startsWith(`${LOCAL_NAME}=`));
	await writeFile(".env", `${[...others, `${LOCAL_NAME}=${url.href}`].join("\n")}\n`);
	return ".env";
}

async function saveForHyperdrive(url: URL): Promise<string> {
	const request = {
		name: "learn-mcp-step-06",
		origin: {
			scheme: "postgres",
			host: url.hostname,
			port: Number(url.port || 5432),
			database: url.pathname.slice(1),
			user: url.username,
			password: url.password,
		},
		// The cache can't see which company is asking, so it could give one
		// company the rows of another.
		caching: { disabled: true },
	};
	await writeFile("hyperdrive.json", `${JSON.stringify(request, null, "\t")}\n`);
	return "hyperdrive.json";
}

try {
	const live = process.argv[2] === "live";
	const url = new URL(await readConnectionString(live ? ".env.owner-live" : ".env.owner-dev"));
	if (live && url.hostname.includes("-pooler")) {
		throw new Error(
			"Turn Connection pooling off in Neon and copy the string again. Hyperdrive has its own pool.",
		);
	}
	const password = randomBytes(32).toString("base64url");
	await withDatabase(url.href, async (client) => setConnectorPassword(client, password));

	// The same address, but signed in as the server. Try it before saving it.
	url.username = CONNECTOR_ROLE;
	url.password = password;
	await withDatabase(url.href, async (client) => client.query("SELECT 1"));

	const file = await (live ? saveForHyperdrive(url) : saveForLocalServer(url));
	console.log(`${CONNECTOR_ROLE} can sign in. The password is in ${file}, and not shown here.`);
} catch (error) {
	console.error(error instanceof Error ? error.message : "Setting the password failed.");
	process.exit(1);
}
