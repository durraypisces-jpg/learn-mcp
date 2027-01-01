import { createHash } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type Postgres18 from "embedded-postgres";
import type Postgres16 from "embedded-postgres-16";

// The tests' own Postgres comes without pgvector. conda-forge, an open-source
// package collection, has it ready-made: for Postgres 16 on Windows, and for 18 on
// Linux. Neon runs 18, so the check on GitHub, which runs on Linux, is the closer one.
// Everything lands in node_modules, which Git ignores, and in no other Postgres.
const SOURCE = "https://conda.anaconda.org/conda-forge";
export type Postgres = typeof Postgres16 | typeof Postgres18;

interface Package {
	postgres: string;
	load: () => Promise<{ default: Postgres }>;
	file: string;
	sha256: string;
}

const PACKAGES: Partial<Record<string, Package>> = {
	"win32-x64": {
		postgres: "embedded-postgres-16",
		load: async () => import("embedded-postgres-16"),
		file: "win-64/pgvector-0.8.6-h2466b09_0.conda",
		sha256: "5730998991a2b7349c4253ed7881f339bd43d005949b655edc616cca8caf21dd",
	},
	"linux-x64": {
		postgres: "embedded-postgres",
		load: async () => import("embedded-postgres"),
		file: "linux-64/pgvector-0.8.6-h1b92c21_0.conda",
		sha256: "c822d543da828d00f48fd67973a8661edcc67342ea7bda8aa51d7d05ee6f4395",
	},
};

// A .conda file is a zip whose parts are not compressed again. This returns the one
// part that holds the program: a tar file, compressed with zstd.
function programPart(zip: Buffer): Buffer {
	let at = 0;
	while (zip.readUInt32LE(at) === 0x04_03_4b_50) {
		const size = zip.readUInt32LE(at + 18);
		const nameEnd = at + 30 + zip.readUInt16LE(at + 26);
		const start = nameEnd + zip.readUInt16LE(at + 28);
		if (zip.toString("utf8", at + 30, nameEnd).startsWith("pkg-")) {
			return zip.subarray(start, start + size);
		}
		at = start + size;
	}
	throw new Error("The pgvector package doesn't look as expected");
}

// Every file in a tar has a header of 512 bytes, and its content fills whole blocks of 512.
function filesIn(tar: Buffer): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	const text = (from: number, to: number) => tar.toString("utf8", from, to).replace(/\0.*$/s, "");
	for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
		const size = Number.parseInt(text(at + 124, at + 136), 8);
		files.set(path.posix.basename(text(at, at + 100)), tar.subarray(at + 512, at + 512 + size));
		at += 512 + Math.ceil(size / 512) * 512;
	}
	return files;
}

// Puts pgvector into the tests' Postgres, once, and returns the class that
// starts it.
export async function preparePostgres(): Promise<Postgres> {
	const system = `${process.platform}-${process.arch}`;
	const found = PACKAGES[system];
	if (!found) {
		throw new Error(`Add the pgvector package for ${system} to test/pgvector.ts`);
	}
	const packages = path.join(import.meta.dirname, "../node_modules");
	const programs = `@embedded-postgres/${system.replace("win32", "windows")}/native`;
	const nested = path.join(packages, found.postgres, "node_modules", programs);
	const beside = path.join(packages, programs);
	const all = await readdir(nested, { recursive: true, withFileTypes: true }).catch(async () =>
		readdir(beside, { recursive: true, withFileTypes: true }),
	);
	if (all.some((file) => file.name === "vector.control")) {
		return (await found.load()).default;
	}
	// The new files belong next to those of plpgsql, which every Postgres has.
	const library = all.find((file) => /^plpgsql\.(dll|so)$/.test(file.name))?.parentPath;
	const extensions = all.find((file) => file.name === "plpgsql.control")?.parentPath;
	if (library === undefined || extensions === undefined) {
		throw new Error(`Run npm install first: ${found.postgres} is not complete`);
	}
	const response = await fetch(`${SOURCE}/${found.file}`);
	if (!response.ok) {
		throw new Error(`conda-forge answered ${response.status} for pgvector`);
	}
	const zip = Buffer.from(await response.arrayBuffer());
	if (createHash("sha256").update(zip).digest("hex") !== found.sha256) {
		throw new Error("This pgvector file is not the one that we checked, so it is not installed");
	}
	const files = filesIn(zstdDecompressSync(programPart(zip)));
	const wanted = [...files].filter(([name]) => /^vector(--.*\.sql|\.dll|\.so)$/.test(name));
	await Promise.all(
		wanted.map(async ([name, content]) =>
			writeFile(path.join(name.endsWith(".sql") ? extensions : library, name), content),
		),
	);
	// Last, because this file says that all the others are there.
	const control = files.get("vector.control");
	if (!control || wanted.length < 2) {
		throw new Error("The pgvector package is not complete");
	}
	await writeFile(path.join(extensions, "vector.control"), control);
	return (await found.load()).default;
}
