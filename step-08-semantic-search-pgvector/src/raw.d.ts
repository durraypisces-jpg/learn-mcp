// Vite's "?raw" gives a file's text, so the browser files stay real files.
declare module "*?raw" {
	const text: string;
	export default text;
}
