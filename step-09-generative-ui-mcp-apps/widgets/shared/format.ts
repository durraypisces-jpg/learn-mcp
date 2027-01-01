// A day is text such as 2026-11-30. It is shown in the reader's own way, and read
// as UTC so that no time zone can turn it into the day before.
export function showDay(day: string): string {
	return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
		timeZone: "UTC",
		day: "numeric",
		month: "short",
		year: "numeric",
	});
}

// 17,089 for a whole amount, and 1,250.50 for any other. Nothing is rounded away.
export const money = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
	trailingZeroDisplay: "stripIfInteger",
});

// 2026-11 becomes Nov 2026.
export function showMonth(month: string): string {
	return new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
		timeZone: "UTC",
		month: "short",
		year: "numeric",
	});
}

// For the scale beside a chart, such as 200K.
export const shortMoney = new Intl.NumberFormat(undefined, { notation: "compact" });
