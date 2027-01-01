import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { SAMPLES } from "./samples.ts";

// The same closed box as in the chat: scripts and styles only from the page
// itself, and no address outside.
const CLOSED =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

function find<T extends Element>(selector: string): T {
	const found = document.querySelector<T>(selector);
	if (!found) {
		throw new Error(`The preview has no ${selector}`);
	}
	return found;
}

const choice = find<HTMLSelectElement>("#sample");
const dark = find<HTMLInputElement>("#dark");
const narrow = find<HTMLInputElement>("#narrow");
const frame = find<HTMLDivElement>("#frame");
const log = find<HTMLPreElement>("#log");

for (const name of Object.keys(SAMPLES)) {
	choice.add(new Option(name));
}

async function show(): Promise<void> {
	const sample = SAMPLES[choice.value];
	if (!sample) {
		return;
	}
	document.body.classList.toggle("dark", dark.checked);
	frame.classList.toggle("narrow", narrow.checked);
	log.textContent = "";
	const box = document.createElement("iframe");
	box.title = choice.value;
	box.setAttribute("sandbox", "allow-scripts allow-forms");
	frame.replaceChildren(box);
	if (!box.contentWindow) {
		return;
	}

	const bridge = new AppBridge(
		null,
		{ name: "Preview", version: "1.0.0" },
		{ serverTools: {}, updateModelContext: { text: {} } },
		{ hostContext: { theme: dark.checked ? "dark" : "light", displayMode: "inline" } },
	);
	bridge.onsizechange = ({ height }) => {
		if (height) {
			box.style.height = `${height}px`;
		}
	};
	bridge.oncalltool = async ({ name, arguments: args }) => {
		log.textContent += `${name} ${JSON.stringify(args)}\n`;
		return (
			sample.calls?.(name, args ?? {}) ?? {
				content: [{ type: "text", text: "This sample has no such tool." }],
				isError: true,
			}
		);
	};
	bridge.onupdatemodelcontext = async ({ content }) => {
		log.textContent += `For the model: ${JSON.stringify(content)}\n`;
		return {};
	};
	const send = async () => {
		await bridge.sendToolInput({ arguments: {} });
		if (sample.result) {
			await bridge.sendToolResult(sample.result);
		}
	};
	bridge.oninitialized = () => void send();
	await bridge.connect(new PostMessageTransport(box.contentWindow, box.contentWindow));
	box.srcdoc = sample.page.replace(
		"<head>",
		() => `<head><meta http-equiv="Content-Security-Policy" content="${CLOSED}">`,
	);
}

for (const input of [choice, dark, narrow]) {
	input.addEventListener("change", () => void show());
}
void show();
