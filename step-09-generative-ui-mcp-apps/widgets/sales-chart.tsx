import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Part, Row, Summary } from "../src/shapes.ts";
import { summarySchema } from "../src/shapes.ts";
import { money, showDay, showMonth, shortMoney } from "./shared/format.ts";
import { Problem, Waiting } from "./shared/states.tsx";
import { callTool, tellModel, useToolResult } from "./shared/use-tool-result.ts";
import "./shared/style.css";
import "./sales-chart.css";

const PARTS = [
	{ by: "month", label: "Months", column: "Month" },
	{ by: "product", label: "Products", column: "Product" },
	{ by: "customer", label: "Customers", column: "Customer" },
] as const;

type Bar = { name: string; revenue: number; orders: number; units: number };

// Two customers can have the same name, so the city tells them apart.
function nameOf(row: Row, by: Part): string {
	const name = String(row[by] ?? "none");
	if (by === "month") {
		return showMonth(name);
	}
	return by === "customer" && row["city"] ? `${name}, ${row["city"]}` : name;
}

function readBar(row: Row, by: Part): Bar {
	return {
		name: nameOf(row, by),
		revenue: Number(row["revenue"]),
		orders: Number(row["orders"]),
		units: Number(row["units"]),
	};
}

// A round number at or above the highest bar, such as 200,000 for 183,400. Every
// bar starts at zero, so twice as long always means twice as much.
function topOf(bars: Array<Bar>): number {
	const highest = Math.max(1, ...bars.map((bar) => bar.revenue));
	const size = 10 ** Math.floor(Math.log10(highest));
	return [1, 2, 4, 5, 10].map((step) => step * size).find((top) => top >= highest) ?? highest;
}

// Time runs from left to right.
function Columns({ bars }: { bars: Array<Bar> }) {
	const [picked, setPicked] = useState<Bar>();
	const top = topOf(bars);
	// With many months, only some names have room below their column.
	const every = Math.ceil(bars.length / 4);
	return (
		<figure>
			<figcaption className="quiet">
				{picked
					? `${picked.name}: ${money.format(picked.revenue)} from ${picked.orders} orders`
					: "Point at a column, or use the Tab key, to see its numbers."}
			</figcaption>
			<div className="plot">
				{[top, top / 2, 0].map((tick) => (
					<div key={tick} className="tick" style={{ bottom: `${(tick / top) * 100}%` }}>
						<span>{shortMoney.format(tick)}</span>
					</div>
				))}
				<ol className="columns">
					{bars.map((bar, at) => (
						<li key={bar.name}>
							<button
								type="button"
								aria-label={`${bar.name}: ${money.format(bar.revenue)} from ${bar.orders} orders`}
								onPointerEnter={() => setPicked(bar)}
								onFocus={() => setPicked(bar)}
								onClick={() => setPicked(bar)}
							>
								<span className="bar" style={{ height: `${(bar.revenue / top) * 100}%` }} />
							</button>
							{at % every === 0 && <span className="name">{bar.name}</span>}
						</li>
					))}
				</ol>
			</div>
		</figure>
	);
}

// A ranking, with room for long names and the number at the end of each bar.
function Ranking({ bars }: { bars: Array<Bar> }) {
	const highest = Math.max(1, ...bars.map((bar) => bar.revenue));
	return (
		<ol className="ranking">
			{bars.map((bar, at) => (
				<li key={`${at} ${bar.name}`}>
					<span>{bar.name}</span>
					<span className="track">
						<span
							className="bar"
							style={{ width: `calc((100% - 8em) * ${bar.revenue / highest})` }}
						/>
						<span className="number">{money.format(bar.revenue)}</span>
					</span>
				</li>
			))}
		</ol>
	);
}

function SalesChart({ app, first }: { app: App; first: Summary }) {
	const [summary, setSummary] = useState(first);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	const { by, from, to, currency, total, hasMore } = summary;
	const bars = summary.rows.map((row) => readBar(row, by));
	const part = PARTS.find((choice) => choice.by === by);

	async function split(next: Part): Promise<void> {
		setBusy(true);
		setProblem("");
		const answer = await callTool(app, "get_sales_summary", { by: next, from, to }, summarySchema);
		setBusy(false);
		if (answer.state === "problem") {
			setProblem(answer.text);
			return;
		}
		setSummary(answer.data);
		tellModel(
			app,
			`The sales chart now shows revenue by ${next} from ${from} to ${to}. Total: ${answer.data.total.revenue} ${currency}.`,
		);
	}

	return (
		<main aria-busy={busy}>
			<header>
				<div>
					<h1>Sales</h1>
					<p className="quiet">
						{showDay(from)} to {showDay(to)}, in {currency}
					</p>
				</div>
				<div role="group" aria-label="Split the sales by">
					{PARTS.map((choice) => (
						<button
							key={choice.by}
							type="button"
							aria-pressed={by === choice.by}
							disabled={busy}
							onClick={() => void split(choice.by)}
						>
							{choice.label}
						</button>
					))}
				</div>
			</header>
			<dl className="totals">
				<div>
					<dt>Revenue</dt>
					<dd>{money.format(total.revenue)}</dd>
				</div>
				<div>
					<dt>Orders</dt>
					<dd>{money.format(total.orders)}</dd>
				</div>
				<div>
					<dt>Customers</dt>
					<dd>{money.format(total.customers)}</dd>
				</div>
				<div>
					<dt>Average order</dt>
					<dd>{money.format(total.average_order)}</dd>
				</div>
			</dl>
			{problem && <Problem text={problem} />}
			{bars.length === 0 ? (
				<p>Nothing was sold in this period.</p>
			) : (
				<>
					{by === "month" ? <Columns key={`${from} ${to}`} bars={bars} /> : <Ranking bars={bars} />}
					{hasMore && (
						<p className="quiet">
							{by === "month"
								? `Only the ${bars.length} newest months are shown.`
								: `Only the first ${bars.length} are shown.`}{" "}
							The totals above cover the whole period.
						</p>
					)}
					<details>
						<summary>Show as a table</summary>
						<div className="scroll">
							<table>
								<thead>
									<tr>
										<th scope="col">{part?.column}</th>
										<th scope="col" className="number">
											Orders
										</th>
										<th scope="col" className="number">
											Units
										</th>
										<th scope="col" className="number">
											Revenue ({currency})
										</th>
									</tr>
								</thead>
								<tbody>
									{bars.map((bar, at) => (
										<tr key={`${at} ${bar.name}`}>
											<th scope="row">{bar.name}</th>
											<td className="number">{money.format(bar.orders)}</td>
											<td className="number">{money.format(bar.units)}</td>
											<td className="number">{money.format(bar.revenue)}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</details>
				</>
			)}
		</main>
	);
}

function Page() {
	const { app, result } = useToolResult("Stockroom sales", summarySchema);
	if (result.state === "problem") {
		return <Problem text={result.text} />;
	}
	if (result.state === "waiting" || !app) {
		return <Waiting text="Loading the sales…" />;
	}
	return <SalesChart key={result.number} app={app} first={result.data} />;
}

const root = document.querySelector("#root");
if (root) {
	createRoot(root).render(<Page />);
}
