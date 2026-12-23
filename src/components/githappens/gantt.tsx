import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { dayNumber, formatDay, todayNumber } from "@/lib/dates";
import { useGantt, type DateRange, type Gantt as GanttData, type GanttIssue, type Sprint } from "@/lib/hooks/use-gantt";
import { Button } from "../ui/button";

type Row =
	| { kind: "group"; id: string; label: string }
	| {
			kind: "item";
			id: string;
			label: string;
			sub: string;
			planned: { start: string; end: string } | null;
			actual: DateRange | null;
	  };

/** null = the overall chart, otherwise the id of the sprint shown. */
type View = number | null;

const startOf = (i: { planned: { start: string } | null; actual: DateRange | null }) => i.planned?.start ?? i.actual?.start ?? "9999";

// min start / max end of some tickets' actual dates; end null while one is open
function actualSpan(issues: GanttIssue[]): DateRange | null {
	const dated = issues.filter((i) => i.actual);
	if (!dated.length) return null;
	const start = dated.map((i) => i.actual!.start).sort()[0];
	const open = dated.some((i) => !i.actual!.end);
	return { start, end: open ? null : dated.map((i) => i.actual!.end!).sort().at(-1)! };
}

const issueRow = (i: GanttIssue): Row => ({
	kind: "item",
	id: i.key,
	label: i.summary,
	sub: [i.key, i.assignee, i.status, !i.planned && "non pianificato"].filter(Boolean).join(" · "),
	planned: i.planned,
	actual: i.actual,
});

/** One row per epic, then one per space for the tickets without an epic. */
function overallRows(gantt: GanttData): Row[] {
	const epics: Row[] = gantt.epics
		.toSorted((a, b) => startOf(a).localeCompare(startOf(b)))
		.map((e) => ({
			kind: "item",
			id: e.key,
			label: e.summary,
			sub: [e.key, e.status, !e.planned && "non pianificato"].filter(Boolean).join(" · "),
			planned: e.planned,
			actual: e.actual,
		}));
	const loose = [...new Set(gantt.issues.map((i) => i.space))].flatMap((space): Row[] => {
		const issues = gantt.issues.filter((i) => i.space === space && !i.epicKey);
		if (!issues.length) return [];
		return [{ kind: "item", id: `${space}-loose`, label: `Attività ${space} senza epic`, sub: `${issues.length} ticket`, planned: null, actual: actualSpan(issues) }];
	});
	return [...epics, ...loose];
}

/** The sprint's tickets grouped by epic, tickets without an epic last. */
function sprintRows(gantt: GanttData, sprint: Sprint): Row[] {
	const issues = gantt.issues.filter((i) => i.sprintId === sprint.id).toSorted((a, b) => startOf(a).localeCompare(startOf(b)));
	const epicName = new Map(gantt.epics.map((e) => [e.key, e.summary]));
	const keys = [...new Set(issues.map((i) => i.epicKey))].sort((a, b) => (a === null ? 1 : b === null ? -1 : 0));
	return keys.flatMap((key) => [
		{ kind: "group", id: `group-${key}`, label: key ? `${epicName.get(key) ?? key} (${key})` : "Senza epic" } as Row,
		...issues.filter((i) => i.epicKey === key).map(issueRow),
	]);
}

/** Days shown: the sprint, or everything from the first sprint to the last review. */
function rangeOf(gantt: GanttData, sprint: Sprint | undefined, today: number) {
	if (sprint) return { from: dayNumber(sprint.start), to: dayNumber(sprint.end) };
	const dates = [
		...gantt.sprints.flatMap((s) => [s.start, s.end]),
		...gantt.milestones.map((m) => m.date),
		...gantt.epics.flatMap((e) => [e.planned?.start, e.planned?.end, e.actual?.start, e.actual?.end]),
	]
		.filter((d): d is string => !!d)
		.map(dayNumber);
	if (!dates.length) return { from: today - 7, to: today + 7 };
	return { from: Math.min(...dates), to: Math.max(today, ...dates) };
}

function Bar({ from, days, start, end, className, label }: { from: number; days: number; start: number; end: number; className: string; label: string }) {
	const left = Math.max(start, from) - from;
	const right = Math.min(end, from + days - 1) - from + 1;
	if (right <= left) return null;
	return (
		<span
			role="img"
			aria-label={label}
			title={label}
			className={cn("absolute h-3", className)}
			style={{ left: `${(left / days) * 100}%`, width: `${((right - left) / days) * 100}%` }}
		/>
	);
}

const LABEL_COLUMN = "w-40 md:w-72";

function Timeline({ rows, from, to, dayWidth, gantt, today, showSprints }: { rows: Row[]; from: number; to: number; dayWidth: number; gantt: GanttData; today: number; showSprints: boolean }) {
	const days = to - from + 1;
	const at = (day: number) => `${((day - from) / days) * 100}%`;
	const inRange = (day: number) => day >= from && day <= to;
	// a tick per day on a sprint, per week (Mondays) on the overall chart
	const ticks = Array.from({ length: days }, (_, i) => from + i).filter((d) => dayWidth >= 24 || new Date(d * 86_400_000).getUTCDay() === 1);
	const dateText = (r: DateRange | { start: string; end: string }) =>
		`dal ${formatDay(dayNumber(r.start), "long")} ${r.end ? `al ${formatDay(dayNumber(r.end), "long")}` : "(in corso)"}`;

	return (
		<div className="overflow-x-auto border-2 border-ink bg-paper shadow-offset">
			<div className="flex w-max min-w-full">
				<div className={cn("sticky left-0 z-20 shrink-0 border-r-2 border-ink bg-paper", LABEL_COLUMN)}>
					<div className="flex h-14 items-end border-b-2 border-ink px-3 pb-1 font-pixel text-xl leading-none text-ink-muted">attività</div>
					{rows.map((r) =>
						r.kind === "group" ? (
							<div key={r.id} className="flex h-8 items-end truncate border-b border-line bg-muted px-3 pb-1 text-sm font-bold" title={r.label}>
								{r.label}
							</div>
						) : (
							<div key={r.id} className="flex h-11 flex-col justify-center border-b border-line px-3" title={r.label}>
								<span className="truncate text-sm leading-tight font-bold">{r.label}</span>
								<span className="truncate text-xs leading-tight text-ink-muted">{r.sub}</span>
							</div>
						),
					)}
				</div>

				<div className="relative flex-1" style={{ minWidth: days * dayWidth }}>
					{/* background: sprints, milestones, today */}
					<div aria-hidden="true" className="pointer-events-none absolute inset-0">
						{showSprints &&
							gantt.sprints.map((s, i) => (
								<div
									key={s.id}
									className={cn("absolute inset-y-0 border-l border-line", i % 2 ? "bg-muted/60" : "bg-yellow-tint/30")}
									style={{ left: at(Math.max(dayNumber(s.start), from)), width: `${((Math.min(dayNumber(s.end), to) - Math.max(dayNumber(s.start), from) + 1) / days) * 100}%` }}
								>
									<span className="absolute top-0.5 left-1 font-pixel text-lg leading-none whitespace-nowrap">{s.name}</span>
								</div>
							))}
						{gantt.milestones
							.filter((m) => inRange(dayNumber(m.date)))
							.map((m) => (
								<div key={m.name} className="absolute inset-y-0 z-10 border-l-2 border-dashed border-ink" style={{ left: at(dayNumber(m.date)) }}>
									<span className="absolute top-0.5 left-1 bg-ink px-1 font-pixel text-lg leading-none text-paper">{m.name}</span>
								</div>
							))}
						{inRange(today) && (
							<div className="absolute inset-y-0 z-10 border-l-2 border-destructive" style={{ left: at(today) }}>
								<span className="absolute top-5 left-1 bg-paper font-pixel text-lg leading-none text-destructive">oggi</span>
							</div>
						)}
					</div>

					<div aria-hidden="true" className="relative h-14 border-b-2 border-ink">
						{ticks.map((d) => (
							<span key={d} className="absolute bottom-0 border-l border-line pb-1 pl-1 text-xs leading-none text-ink-muted" style={{ left: at(d) }}>
								{dayWidth >= 24 ? new Date(d * 86_400_000).getUTCDate() : formatDay(d, "short")}
							</span>
						))}
					</div>
					{rows.map((r) =>
						r.kind === "group" ? (
							<div key={r.id} className="h-8 border-b border-line bg-muted/60" />
						) : (
							<div key={r.id} className="relative h-11 border-b border-line">
								{r.planned && (
									<Bar
										from={from}
										days={days}
										start={dayNumber(r.planned.start)}
										end={dayNumber(r.planned.end)}
										className="top-2 border-2 border-ink bg-yellow-tint"
										label={`${r.label}: pianificato ${dateText(r.planned)}`}
									/>
								)}
								{r.actual && (
									<Bar
										from={from}
										days={days}
										start={dayNumber(r.actual.start)}
										end={r.actual.end ? dayNumber(r.actual.end) : today}
										className={cn("top-6 border-2 border-ink", r.actual.end ? "bg-ink" : "bg-ink/35")}
										label={`${r.label}: effettivo ${dateText(r.actual)}`}
									/>
								)}
							</div>
						),
					)}
				</div>
			</div>
		</div>
	);
}

function Legend() {
	return (
		<ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium">
			<li className="flex items-center gap-2">
				<span className="h-3 w-8 border-2 border-ink bg-yellow-tint" /> Pianificato (Start date → Due date)
			</li>
			<li className="flex items-center gap-2">
				<span className="h-3 w-8 border-2 border-ink bg-ink" /> Effettivo
			</li>
			<li className="flex items-center gap-2">
				<span className="h-3 w-8 border-2 border-ink bg-ink/35" /> In corso
			</li>
			<li className="flex items-center gap-2">
				<span className="h-4 border-l-2 border-dashed border-ink" /> Revisione
			</li>
			<li className="flex items-center gap-2">
				<span className="h-4 border-l-2 border-destructive" /> Oggi
			</li>
		</ul>
	);
}

function ViewPicker({ sprints, view, onChange }: { sprints: Sprint[]; view: View; onChange: (view: View) => void }) {
	const options: { value: View; label: string }[] = [{ value: null, label: "Complessivo" }, ...sprints.map((s) => ({ value: s.id, label: s.name }))];
	return (
		<div role="group" aria-label="Diagramma" className="flex flex-wrap gap-2">
			{options.map((o) => (
				<Button
					key={o.value ?? "overall"}
					type="button"
					variant="chip"
					size="sm"
					aria-pressed={view === o.value}
					onClick={() => onChange(o.value)}
					className="aria-pressed:bg-ink aria-pressed:text-paper"
				>
					{o.label}
				</Button>
			))}
		</div>
	);
}

function Chart({ gantt }: { gantt: GanttData }) {
	const [today] = useState(todayNumber);
	// open on the sprint in progress, if there is one
	const [view, setView] = useState<View>(
		() => gantt.sprints.find((s) => dayNumber(s.start) <= today && today <= dayNumber(s.end))?.id ?? null,
	);
	const sprint = gantt.sprints.find((s) => s.id === view);
	const rows = useMemo(() => (sprint ? sprintRows(gantt, sprint) : overallRows(gantt)), [gantt, sprint]);
	const { from, to } = rangeOf(gantt, sprint, today);

	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-4">
				<ViewPicker sprints={gantt.sprints} view={view} onChange={setView} />
				<Legend />
			</div>
			{rows.length ? (
				<Timeline rows={rows} from={from} to={to} dayWidth={sprint ? 56 : 8} gantt={gantt} today={today} showSprints={!sprint} />
			) : (
				<p className="p-8 text-center text-ink-muted">Nessuna attività in questo sprint.</p>
			)}
			<span className="text-sm text-ink-muted">
				Generato da Jira il {new Date(gantt.generatedAt).toLocaleString("it-IT", { dateStyle: "long", timeStyle: "short" })}.
			</span>
		</>
	);
}

export default function Gantt() {
	const { status, gantt } = useGantt();

	return (
		<section id="pianificazione" className="scroll-mt-4 border-t-2 border-ink">
			<div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 py-16 md:px-10">
				<div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b-2 border-ink pb-4">
					<div className="flex flex-col">
						<span className="font-pixel text-[22px] leading-none text-ink-muted">git log --graph</span>
						<h2 className="text-[40px] leading-none font-extrabold">Pianificazione</h2>
					</div>
					<span className="text-sm font-medium text-ink-muted">Diagrammi di Gantt delle attività, pianificate ed effettive, da Jira.</span>
				</div>
				{status === "loading" && <p role="status" className="p-8 text-center text-ink-muted">Carico la pianificazione…</p>}
				{status === "missing" && <p className="p-8 text-center text-ink-muted">I diagrammi di Gantt non sono ancora disponibili.</p>}
				{status === "error" && <p role="alert" className="p-8 text-center text-ink-muted">Non riesco a caricare la pianificazione. Riprova tra poco.</p>}
				{gantt && <Chart gantt={gantt} />}
			</div>
		</section>
	);
}
