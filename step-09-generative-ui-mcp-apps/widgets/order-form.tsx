import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { OrderChoices, OrderForm, SavedOrder } from "../src/shapes.ts";
import { orderChoicesSchema, orderFormSchema, savedOrderSchema } from "../src/shapes.ts";
import { money, showDay } from "./shared/format.ts";
import { Problem, Waiting } from "./shared/states.tsx";
import type { ToolResult } from "./shared/use-tool-result.ts";
import { callTool, tellModel, useToolResult } from "./shared/use-tool-result.ts";
import "./shared/style.css";
import "./order-form.css";

const MOST_LINES = 50;
const MOST_UNITS = 10_000;

// The quantity is text, and starts empty: with a 1 already in the box, a busy
// person could save the wrong number without noticing.
type Line = { id: number; product: string; quantity: string };

function same(one: string, other: string): boolean {
	return one.toLowerCase() === other.toLowerCase();
}

// A whole number from 1 to 10,000, or nothing. The server checks it again.
function readQuantity(text: string): number | undefined {
	const quantity = /^\d{1,5}$/.test(text.trim()) ? Number(text) : 0;
	return quantity >= 1 && quantity <= MOST_UNITS ? quantity : undefined;
}

// An empty box isn't wrong yet, only missing.
function wrongQuantity(text: string): boolean {
	return text.trim() !== "" && readQuantity(text) === undefined;
}

// Starts the form with what the user said in the chat. A name that isn't in the
// list is never replaced by a similar one: the person chooses.
function start(form: OrderForm, choices: OrderChoices) {
	const unknown: Array<string> = [];
	const wanted = form.customer;
	const customer = wanted
		? choices.customers.find(({ value, label }) => same(value, wanted) || same(label, wanted))
		: undefined;
	if (wanted && !customer) {
		unknown.push(wanted);
	}
	const used = new Set<string>();
	const lines = form.lines.map((line, id): Line => {
		const product = choices.products.find(({ name }) => same(name, line.product))?.name;
		if (!product || used.has(product)) {
			unknown.push(line.product);
			return { id, product: "", quantity: line.quantity === null ? "" : String(line.quantity) };
		}
		used.add(product);
		return { id, product, quantity: line.quantity === null ? "" : String(line.quantity) };
	});
	return {
		unknown,
		customer: customer?.value ?? "",
		lines: lines.length > 0 ? lines : [{ id: 0, product: "", quantity: "" }],
	};
}

// What the server saved, with the server's prices and not the page's.
function Receipt({ order }: { order: SavedOrder }) {
	return (
		<main>
			<h1 role="status">
				Order {order.order_id} {order.already_saved ? "was already saved" : "is saved"}
			</h1>
			<p className="quiet">
				{order.customer}, {showDay(order.date)}
			</p>
			<div className="scroll">
				<table>
					<thead>
						<tr>
							<th scope="col">Product</th>
							<th scope="col" className="number">
								Quantity
							</th>
							<th scope="col" className="number less">
								Price
							</th>
							<th scope="col" className="number">
								Amount ({order.currency})
							</th>
						</tr>
					</thead>
					<tbody>
						{order.lines.map((line) => (
							<tr key={line.product}>
								<th scope="row">{line.product}</th>
								<td className="number">{line.quantity}</td>
								<td className="number less">{money.format(line.unit_price)}</td>
								<td className="number">{money.format(line.amount)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<p className="total">
				Total: {order.currency} {money.format(order.total)}
			</p>
		</main>
	);
}

function Form({ app, form, choices }: { app: App; form: OrderForm; choices: OrderChoices }) {
	const [first] = useState(() => start(form, choices));
	const [customer, setCustomer] = useState(first.customer);
	const [lines, setLines] = useState(first.lines);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	const [saved, setSaved] = useState<SavedOrder>();

	if (saved) {
		return <Receipt order={saved} />;
	}

	const ready = lines.flatMap(({ product, quantity }) => {
		const units = readQuantity(quantity);
		return product && units ? [{ product, quantity: units }] : [];
	});
	// Names exactly what is missing, so that nobody has to search for it.
	const missing = [
		customer === "" && "choose a customer",
		...lines.flatMap(({ product, quantity }, at) => [
			!product && `choose product ${at + 1}`,
			!quantity.trim() && `type the quantity of ${product || `product ${at + 1}`}`,
		]),
	].filter(Boolean);
	const complete = missing.length === 0 && ready.length === lines.length;
	const total = ready.reduce(
		(sum, line) =>
			sum +
			line.quantity * (choices.products.find(({ name }) => name === line.product)?.price ?? 0),
		0,
	);

	function change(id: number, part: Partial<Line>): void {
		setLines(lines.map((line) => (line.id === id ? { ...line, ...part } : line)));
	}

	async function save(): Promise<void> {
		setBusy(true);
		setProblem("");
		const answer = await callTool(
			app,
			"create_order",
			// The same request_id every time, so pressing again can't save a second order.
			{ customer, lines: ready, request_id: form.request_id },
			savedOrderSchema,
		);
		setBusy(false);
		if (answer.state === "problem") {
			setProblem(
				"The order isn't confirmed. You can press Save again: the same order is never saved twice. If it still fails, or you want to change the order first, ask in the chat whether it was saved.",
			);
			return;
		}
		setSaved(answer.data);
		tellModel(
			app,
			`The user saved order ${answer.data.order_id} with the form: ${answer.data.customer}, total ${answer.data.currency} ${answer.data.total}. Don't save it again.`,
		);
	}

	return (
		<main aria-busy={busy}>
			<h1>New order</h1>
			<p className="quiet">Nothing is saved until you press Save order.</p>
			{first.unknown.length > 0 && (
				<p role="status">
					Please choose from the list for: {first.unknown.map((name) => `“${name}”`).join(", ")}.
				</p>
			)}
			{choices.incomplete && (
				<p className="quiet">
					These lists are too long to show in full. If a name is missing, ask for the order in the
					chat.
				</p>
			)}
			<fieldset disabled={busy}>
				<label className="field">
					Customer
					<select value={customer} onChange={(event) => setCustomer(event.target.value)}>
						<option value="">Choose a customer</option>
						{choices.customers.map(({ label, value }) => (
							<option key={value} value={value}>
								{label}
							</option>
						))}
					</select>
				</label>
				{lines.map((line, at) => (
					<div className="line" key={line.id} role="group" aria-label={`Product ${at + 1}`}>
						<label className="field">
							Product
							<select
								value={line.product}
								onChange={(event) => change(line.id, { product: event.target.value })}
							>
								<option value="">Choose a product</option>
								{choices.products
									// Each product only once in an order.
									.filter(
										({ name }) =>
											name === line.product || !lines.some(({ product }) => product === name),
									)
									.map(({ name, price }) => (
										<option key={name} value={name}>
											{name} ({money.format(price)})
										</option>
									))}
							</select>
						</label>
						<label className="field units">
							Quantity
							<input
								type="text"
								inputMode="numeric"
								value={line.quantity}
								aria-invalid={wrongQuantity(line.quantity)}
								onChange={(event) => change(line.id, { quantity: event.target.value })}
							/>
						</label>
						{lines.length > 1 && (
							<button
								type="button"
								aria-label={`Remove product ${at + 1}`}
								onClick={() => setLines(lines.filter(({ id }) => id !== line.id))}
							>
								Remove
							</button>
						)}
					</div>
				))}
				{lines.some(({ quantity }) => wrongQuantity(quantity)) && (
					<Problem text="A quantity is a whole number from 1 to 10,000." />
				)}
				<button
					type="button"
					disabled={lines.length >= Math.min(MOST_LINES, choices.products.length)}
					onClick={() =>
						setLines([
							...lines,
							{ id: Math.max(...lines.map(({ id }) => id)) + 1, product: "", quantity: "" },
						])
					}
				>
					Add a product
				</button>
			</fieldset>
			<p className="total">
				Estimated total: {choices.currency} {money.format(total)}
			</p>
			{problem && <Problem text={problem} />}
			<button
				type="button"
				className="main"
				disabled={busy || !complete}
				onClick={() => void save()}
			>
				{busy ? "Saving…" : "Save order"}
			</button>
			{missing.length > 0 && <p role="status">Before you can save: {missing.join(", ")}.</p>}
		</main>
	);
}

// The names and prices come from the server now, and not from the chat.
function Opened({ app, form }: { app: App; form: OrderForm }) {
	const [choices, setChoices] = useState<ToolResult<OrderChoices>>();
	useEffect(() => {
		void callTool(app, "list_order_choices", {}, orderChoicesSchema).then(setChoices);
	}, [app]);
	if (!choices) {
		return <Waiting text="Loading the customers and products…" />;
	}
	return choices.state === "problem" ? (
		<Problem text={`${choices.text} Nothing was saved.`} />
	) : (
		<Form app={app} form={form} choices={choices.data} />
	);
}

function Page() {
	const { app, result } = useToolResult("Stockroom order form", orderFormSchema);
	if (result.state === "problem") {
		return <Problem text={result.text} />;
	}
	if (result.state === "waiting" || !app) {
		return <Waiting text="Opening the form…" />;
	}
	return <Opened key={result.number} app={app} form={result.data} />;
}

const root = document.querySelector("#root");
if (root) {
	createRoot(root).render(<Page />);
}
