// Every live sales database: the Worker's binding, and the file with the owner's
// connection string. Git ignores these files. A new enterprise company gets a
// line here, and then no migration can forget it.
export const LIVE_DATABASES = [
	{ binding: "HYPERDRIVE", file: ".env.owner-live" },
	{ binding: "HYPERDRIVE_RETAILER", file: ".env.owner-retailer" },
];
