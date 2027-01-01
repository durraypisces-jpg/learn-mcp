// Builds every page in widgets/ into one file with its script and styles inside:
//   npm run build:widgets
// The box in the chat loads nothing from other addresses, so each page must
// bring everything along. src/widgets.ts serves the files from dist/widgets.
import { glob, stat } from "node:fs/promises";
import path from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = path.join(import.meta.dirname, "../widgets");
const outDir = path.join(import.meta.dirname, "../dist/widgets");

// One build for each page, because a file that holds everything can't share parts.
for await (const page of glob("*.html", { cwd: root })) {
	await build({
		root,
		// The Worker's own vite.config.ts is for the server, not for these pages.
		configFile: false,
		logLevel: "warn",
		plugins: [viteSingleFile()],
		build: { outDir, emptyOutDir: false, rollupOptions: { input: path.join(root, page) } },
	});
	const { size } = await stat(path.join(outDir, page));
	console.log(`${page}: ${Math.round(size / 1000)} KB`);
}
