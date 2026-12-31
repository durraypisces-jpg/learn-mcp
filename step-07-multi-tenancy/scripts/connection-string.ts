import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

// Reads the Neon connection string from a file that Git ignores. It shows which
// database this is, and never the password.
export async function readConnectionString(file: string): Promise<string> {
	const url = parseEnv(await readFile(file, "utf8"))["DATABASE_URL"];
	if (!url?.startsWith("postgres")) {
		throw new Error(`Put your Neon connection string in ${file}, on the line DATABASE_URL=`);
	}
	console.log(`Database: ${new URL(url).hostname} (from ${file})`);
	return url;
}
