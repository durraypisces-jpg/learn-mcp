// The only AI apps that may ask people to sign in here. Each one is identified
// by the address of a document that the app itself publishes (its Client ID
// Metadata Document). Adding an app is a change to this list, not a request
// that a stranger can send.
const KNOWN_APPS = [
	{ name: "Claude", clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata" },
	{
		name: "ChatGPT",
		clientId: "https://chatgpt.com/oauth/client.json",
		// ChatGPT signs its token requests, and this holds the public keys.
		keys: "https://chatgpt.com/oauth/jwks.json",
	},
];

const ALLOWED_ADDRESSES = new Set(
	KNOWN_APPS.flatMap(({ clientId, keys }) => (keys ? [clientId, keys] : [clientId])),
);

export function knownAppName(clientId: string): string | undefined {
	return KNOWN_APPS.find((app) => app.clientId === clientId)?.name;
}

// Better Auth reads the apps' documents through this function. Only the exact
// addresses above are ever fetched, so nobody can point our server at another
// address, and a redirect can't lead it away from them.
export async function fetchKnownApp(
	input: string | URL | Request,
	init?: RequestInit,
): Promise<Response> {
	const address = new Request(input).url;
	if (!ALLOWED_ADDRESSES.has(address)) {
		throw new Error(`Not a known app: ${address}`);
	}
	const response = await fetch(address, { ...init, redirect: "manual" });
	// 304 is not a redirect: it means that the copy we already have is still good.
	if (response.status >= 300 && response.status < 400 && response.status !== 304) {
		throw new Error(`${address} answered with a redirect, which is not allowed`);
	}
	return response;
}
