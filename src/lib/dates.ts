// "2026-10-16" -> days since epoch, so dates compare without timezone drift
export const dayNumber = (iso: string) => {
	const [y, m, d] = iso.split("-").map(Number);
	return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** Today's local date as a day number (see dayNumber). */
export const todayNumber = () => {
	const now = new Date();
	return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
};

export const formatDay = (day: number, month: "long" | "short") =>
	new Date(day * 86_400_000).toLocaleDateString("it-IT", { day: "numeric", month, timeZone: "UTC" });

export const formatDate = (iso: string, month: "long" | "short") => formatDay(dayNumber(iso), month);
