// Gives the server's login a new random password. Nobody has to see or type it.
//   npm run db:password           the practice branch step-07-dev. The connection
//                                 string goes into .env, where cf dev reads it.
//   npm run db:password -- live   the live branch step-07. The request for
//                                 Hyperdrive goes into hyperdrive.json.
//   npm run db:password -- retailer   the same for the large retailer's own database
// Git ignores both files. Running this again replaces the password, so on the live
// branch the server can't sign in until Hyperdrive has the new one too.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { withDatabase } from "../src/db.ts";
import { readConnectionString } from "./connection-string.ts";
import { CONNECTOR_ROLE, setConnectorPassword } from "./connector-role.ts";
import { LIVE_DATABASES } from "./databases.ts";

// On this computer both ways lead to step-07-dev, so that practice never touches
// a live database. That two databases stay apart is what the tests check.
const LOCAL_NAMES = LIVE_DATABASES.map(
	({ binding }) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`,
);

async function saveForLocalServer(url: URL): Promise<string> {
	const old = await readFile(".env", "utf8").catch(() => "");
	const others = old
		.split(/\r?\n/)
		.filter((line) => line !== "" && !LOCAL_NAMES.some((name) => line.startsWith(`${name}=`)));
	const own = LOCAL_NAMES.map((name) => `${name}=${url.href}`);
	await writeFile(".env", `${[...others, ...own].join("\n")}\n`);
	return ".env";
}

async function saveForHyperdrive(url: URL, name: string): Promise<string> {
	const request = {
		name,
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
	const target = z.enum(["dev", "live", "retailer"]).parse(process.argv[2] ?? "dev");
	const live = target !== "dev";
	const url = new URL(await readConnectionString(`.env.owner-${target}`));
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

	const file = await (live
		? saveForHyperdrive(
				url,
				target === "live" ? "learn-mcp-step-07" : `learn-mcp-step-07-${target}`,
			)
		: saveForLocalServer(url));
	console.log(`${CONNECTOR_ROLE} can sign in. The password is in ${file}, and not shown here.`);
} catch (error) {
	console.error(error instanceof Error ? error.message : "Setting the password failed.");
	process.exit(1);
}
