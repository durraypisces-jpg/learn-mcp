import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Filters, OrdersPage } from "../src/shapes.ts";
import { ordersPageSchema } from "../src/shapes.ts";
import { money, showDay } from "./shared/format.ts";
import { Problem, Waiting } from "./shared/states.tsx";
import { callTool, tellModel, useToolResult } from "./shared/use-tool-result.ts";
import "./shared/style.css";

const SORTS = [
	{ sort: "newest", label: "Newest first" },
	{ sort: "largest", label: "Largest first" },
] as const;

// Says which orders these are, so that nobody takes a part for the whole.
function describe({ from, to, customer, product }: Filters): string {
	return [
		customer && `customer contains “${customer}”`,
		product && `with a product like “${product}”`,
		from && `from ${showDay(from)}`,
		to && `to ${showDay(to)}`,
	]
		.filter(Boolean)
		.join(", ");
}

function OrdersTable({ app, first }: { app: App; first: OrdersPage }) {
	const [page, setPage] = useState(first);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	const { orders, matching_orders: matching, filters, next_cursor: cursor } = page;
	const sort = filters.sort ?? "newest";
	const about = describe(filters);

	// Asks the server through the chat app, which adds the user's own sign-in. So
	// the server checks the person and the company again, as in every call.
	async function load(args: object, before: OrdersPage["orders"]): Promise<void> {
		setBusy(true);
		setProblem("");
		const answer = await callTool(app, "list_orders", args, ordersPageSchema);
		setBusy(false);
		if (answer.state === "problem") {
			setProblem(answer.text);
			return;
		}
		const next = { ...answer.data, orders: [...before, ...answer.data.orders] };
		setPage(next);
		tellModel(
			app,
			`The orders table now shows ${next.orders.length} of ${next.matching_orders} orders, ${next.filters.sort ?? "newest"} first. Order numbers on the screen: ${next.orders.map((order) => order.order_id).join(", ")}.`,
		);
	}

	if (matching === 0) {
		return <p>No orders match{about && `: ${about}`}.</p>;
	}
	return (
		<main aria-busy={busy}>
			<header>
				<div>
					<h1>Orders</h1>
					<p className="quiet" role="status">
						{orders.length} of {matching} shown{about && `, ${about}`}
					</p>
				</div>
				<div role="group" aria-label="Sort all orders">
					{SORTS.map((choice) => (
						<button
							key={choice.sort}
							type="button"
							aria-pressed={sort === choice.sort}
							disabled={busy}
							onClick={() => void load({ ...filters, sort: choice.sort }, [])}
						>
							{choice.label}
						</button>
					))}
				</div>
			</header>
			{problem && <Problem text={problem} />}
			<div className="scroll">
				<table>
					<thead>
						<tr>
							<th scope="col">Order</th>
							<th scope="col">Date</th>
							<th scope="col">Customer</th>
							<th scope="col" className="number less">
								Products
							</th>
							<th scope="col" className="number">
								Total ({page.currency})
							</th>
						</tr>
					</thead>
					<tbody>
						{orders.map((order) => (
							<tr key={order.order_id}>
								<th scope="row">{order.order_id}</th>
								<td className="day">{showDay(order.date)}</td>
								<td>{order.customer}</td>
								<td className="number less">{order.products}</td>
								<td className="number">{money.format(order.total)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{cursor && (
				<button type="button" disabled={busy} onClick={() => void load({ cursor }, orders)}>
					{busy ? "Loading…" : "Load more"}
				</button>
			)}
		</main>
	);
}

function Page() {
	const { app, result } = useToolResult("Stockroom orders", ordersPageSchema);
	if (result.state === "problem") {
		return <Problem text={result.text} />;
	}
	if (result.state === "waiting" || !app) {
		return <Waiting text="Loading the orders…" />;
	}
	return <OrdersTable key={result.number} app={app} first={result.data} />;
}

const root = document.querySelector("#root");
if (root) {
	createRoot(root).render(<Page />);
}
