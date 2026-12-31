// Runs in the person's browser on the sign-in pages. Better Auth signs
// the address of each page, and this sends that signed part back unchanged, so
// nobody can alter the app's request on the way.
const oauthQuery = location.search.slice(1);
const message = document.querySelector("#message");

async function post(path, body) {
	const response = await fetch(`/api/auth${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
	});
	const answer = await response.json().catch(() => null);
	if (!response.ok) {
		throw new Error(answer?.message ?? answer?.error_description ?? "Something went wrong.");
	}
	return answer;
}

const actions = {
	async signIn(form) {
		return post("/sign-in/email", {
			email: form.get("email"),
			password: form.get("password"),
		});
	},
	async signUp(form) {
		return post("/sign-up/email", {
			name: form.get("name"),
			email: form.get("email"),
			password: form.get("password"),
		});
	},
	async chooseCompany(form) {
		await post("/organization/set-active", { organizationId: form.get("company") });
		return post("/oauth2/continue", { postLogin: true });
	},
	async acceptInvitation(form) {
		await post("/organization/accept-invitation", { invitationId: form.get("invitation") });
		return {
			done: "You are in. Now connect the server from your AI app, and choose this company.",
		};
	},
	async allow() {
		return post("/oauth2/consent", { accept: true });
	},
	async deny() {
		return post("/oauth2/consent", { accept: false });
	},
};

function setBusy(form, busy) {
	for (const button of form.querySelectorAll("button")) {
		button.disabled = busy;
	}
}

async function send(form, action) {
	setBusy(form, true);
	message.textContent = "One moment…";
	try {
		const answer = await actions[action](new FormData(form));
		if (answer?.url) {
			location.assign(answer.url);
			return;
		}
		if (answer?.done) {
			message.textContent = answer.done;
			return;
		}
		// The page has invitations to show once it knows who the person is.
		if (location.pathname === "/invitations") {
			location.reload();
			return;
		}
		message.textContent = "You are signed in. Now connect the server from Claude or ChatGPT.";
	} catch (error) {
		message.textContent = error.message;
	}
	setBusy(form, false);
}

for (const form of document.querySelectorAll("form")) {
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		void send(form, event.submitter.value);
	});
}
