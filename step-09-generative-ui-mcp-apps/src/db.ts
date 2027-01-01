import { Client } from "pg";

// Opens one connection, lends it to the work, and always closes it, also when the
// work fails. A Worker can't keep a connection from one request for the next. In
// the live server this one only goes to Hyperdrive, which is near and keeps a few
// real connections to Neon open for everybody.
export async function withDatabase<T>(
	connectionString: string,
	work: (client: Client) => Promise<T>,
): Promise<T> {
	// On the free plan Neon sleeps after a few quiet minutes, and waking up takes a moment.
	const client = new Client({ connectionString, connectionTimeoutMillis: 20_000 });
	// Without a listener, a connection that drops would crash the whole request.
	// On Cloudflare it also hears our own goodbye as "This socket has been closed",
	// which is not a problem, so it stays quiet once the work is over.
	let working = true;
	client.on("error", (error) => {
		if (working) {
			console.error("Database connection lost:", error.message);
		}
	});
	await client.connect();
	try {
		return await work(client);
	} finally {
		working = false;
		await client.end();
	}
}
