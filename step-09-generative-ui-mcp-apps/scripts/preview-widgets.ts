// Opens the built pages with made-up results, without a server, a login or a chat:
//   npm run preview:widgets
// It stands in for Claude and ChatGPT, in a box as closed as theirs.
import path from "node:path";
import { createServer } from "vite";

const server = await createServer({
	root: path.join(import.meta.dirname, "../widgets/preview"),
	configFile: false,
	server: { port: 5199, strictPort: true, fs: { allow: [path.join(import.meta.dirname, "..")] } },
});
await server.listen();
server.printUrls();
