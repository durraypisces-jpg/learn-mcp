export function Waiting({ text }: { text: string }) {
	return (
		<p role="status" className="quiet">
			{text}
		</p>
	);
}

// The word says it too, because not everybody can see the colour.
export function Problem({ text }: { text: string }) {
	return (
		<p role="alert" className="problem">
			<strong>Problem:</strong> {text}
		</p>
	);
}
