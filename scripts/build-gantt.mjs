// Reads the Jira spaces and writes public/gantt.json, read by the site at runtime
// (<base>/gantt.json) to draw the Gantt charts.
//
// Needs JIRA_BASE_URL (https://<site>.atlassian.net), JIRA_EMAIL and JIRA_API_TOKEN.
// Locally: node --env-file=.env.local scripts/build-gantt.mjs
// Without them it only warns and writes nothing (the site then hides the charts).
//
// Per ticket:
// - planned: Start date -> Due date (Start date missing: creation date). No Due date, no planned bar.
// - actual: first move to an "in progress" status -> last move to a "done" status,
//   read from the changelog. Status categories are used instead of names ("In corso", ...).
// - sprint: C8 tickets use their Sprint field; the others (SWE is Kanban) go to the C8 sprint
//   their reference date falls in (Start date, else actual start, else creation date).
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const PROJECTS = ["SWE", "C8"];
const SPRINT_PROJECT = "C8";
// review dates: RTB from the Piano di Progetto, PB from the capitolato's delivery target
const MILESTONES = [
	{ name: "RTB", date: "2027-01-15" },
	{ name: "PB", date: "2027-03-26" },
];

const out = path.resolve(import.meta.dirname, "..", "public", "gantt.json");
const { JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN } = process.env;

if (!JIRA_BASE_URL || !JIRA_EMAIL || !JIRA_API_TOKEN) {
	console.warn("gantt: JIRA_BASE_URL, JIRA_EMAIL or JIRA_API_TOKEN not set, skipping public/gantt.json");
	process.exit(0);
}

const base = JIRA_BASE_URL.replace(/\/+$/, "");
const auth = `Basic ${Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64")}`;

async function jira(url) {
	const res = await fetch(base + url, { headers: { Authorization: auth, Accept: "application/json" } });
	if (!res.ok) throw new Error(`${res.status} ${res.statusText} on ${url.split("?")[0]}`);
	return res.json();
}

// ISO timestamp -> "YYYY-MM-DD" in Italian time
const toDay = (iso) => (iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date(iso)) : null);

// runs fn on every item, a few at a time, so we don't hammer the API
async function mapPool(items, size, fn) {
	const results = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
	return results;
}

async function findFields() {
	const fields = await jira("/rest/api/3/field");
	const startDate = fields.find((f) => f.name?.toLowerCase() === "start date")?.id;
	const sprint = fields.find((f) => f.schema?.custom === "com.pyxis.greenhopper.jira:gh-sprint")?.id;
	if (!startDate) console.warn("gantt: no \"Start date\" field found, planned bars start at creation");
	return { startDate, sprint };
}

// status id -> "new" | "indeterminate" | "done"
async function statusCategories() {
	const statuses = await jira("/rest/api/3/status");
	return new Map(statuses.map((s) => [s.id, s.statusCategory?.key]));
}

async function searchIssues(fieldIds) {
	const jql = `project in (${PROJECTS.join(", ")}) ORDER BY created ASC`;
	const fields = ["summary", "issuetype", "status", "assignee", "parent", "project", "created", "resolutiondate", "duedate", ...fieldIds];
	const issues = [];
	let token;
	do {
		const params = new URLSearchParams({ jql, fields: fields.join(","), maxResults: "100" });
		if (token) params.set("nextPageToken", token);
		const page = await jira(`/rest/api/3/search/jql?${params}`);
		issues.push(...page.issues);
		token = page.isLast ? undefined : page.nextPageToken;
	} while (token);
	return issues;
}

async function changelog(key) {
	const histories = [];
	let startAt = 0;
	for (;;) {
		const page = await jira(`/rest/api/3/issue/${key}/changelog?startAt=${startAt}&maxResults=100`);
		histories.push(...page.values);
		if (page.isLast || !page.values.length) return histories;
		startAt += page.values.length;
	}
}

// { start, end } from the status changes; end stays null while the ticket is open
function actualDates(histories, categories, issue) {
	const moves = histories
		.flatMap((h) => h.items.filter((i) => i.fieldId === "status" || i.field === "status").map((i) => ({ at: h.created, to: categories.get(i.to) })))
		.sort((a, b) => a.at.localeCompare(b.at));
	const started = moves.find((m) => m.to === "indeterminate" || m.to === "done");
	const done = issue.fields.status?.statusCategory?.key === "done";
	const finished = done ? (moves.findLast((m) => m.to === "done")?.at ?? issue.fields.resolutiondate) : null;
	const start = toDay(started?.at ?? finished);
	return start ? { start, end: toDay(finished) } : null;
}

function plannedDates(fields, ids) {
	const end = fields.duedate;
	if (!end) return null;
	let start = (ids.startDate && fields[ids.startDate]) || toDay(fields.created);
	if (start > end) start = end;
	return { start, end };
}

async function boardSprints() {
	const boards = await jira(`/rest/agile/1.0/board?projectKeyOrId=${SPRINT_PROJECT}`);
	const board = boards.values.find((b) => b.type === "scrum") ?? boards.values[0];
	if (!board) throw new Error(`no board for ${SPRINT_PROJECT}`);
	const sprints = [];
	let startAt = 0;
	for (;;) {
		const page = await jira(`/rest/agile/1.0/board/${board.id}/sprint?startAt=${startAt}&maxResults=50`);
		sprints.push(...page.values);
		if (page.isLast || !page.values.length) break;
		startAt += page.values.length;
	}
	return sprints
		.filter((s) => s.startDate && s.endDate)
		.map((s) => ({ id: s.id, name: s.name, start: toDay(s.startDate), end: toDay(s.endDate), state: s.state }))
		.sort((a, b) => a.start.localeCompare(b.start));
}

// the last sprint started on or before the date; a date in the gap between two sprints
// goes to the next one (work started while planning it). Before the first sprint or
// after the last one: no sprint.
function sprintAt(sprints, day) {
	const sprint = sprints.findLast((s) => s.start <= day);
	if (!sprint) return null;
	if (day <= sprint.end) return sprint.id;
	return sprints.find((s) => s.start > day)?.id ?? null;
}

// min start / max end of the children; end is null while one of them is still open
function span(items) {
	const dated = items.filter((i) => i.actual);
	if (!dated.length) return null;
	const start = dated.map((i) => i.actual.start).sort()[0];
	const open = dated.some((i) => !i.actual.end);
	return { start, end: open ? null : dated.map((i) => i.actual.end).sort().at(-1) };
}

try {
	const [ids, categories, sprints] = await Promise.all([findFields(), statusCategories(), boardSprints()]);
	const raw = await searchIssues([ids.startDate, ids.sprint].filter(Boolean));
	const histories = await mapPool(raw, 5, (issue) => changelog(issue.key));

	const level = (issue) => issue.fields.issuetype?.hierarchyLevel ?? 0;
	const byKey = new Map(raw.map((issue) => [issue.key, issue]));
	// walks up the parents (sub-task -> task -> epic) until it finds an epic
	const epicOf = (issue) => {
		for (let p = issue.fields.parent; p; p = byKey.get(p.key)?.fields.parent) {
			if ((p.fields?.issuetype?.hierarchyLevel ?? byKey.get(p.key)?.fields.issuetype?.hierarchyLevel) === 1) return p.key;
		}
		return null;
	};

	const levels = raw.map(level);
	const all = raw.map((issue, i) => {
		const { fields } = issue;
		const planned = plannedDates(fields, ids);
		const actual = actualDates(histories[i], categories, issue);
		const jiraSprints = (ids.sprint && fields[ids.sprint]) || [];
		const lastSprint = jiraSprints.toSorted((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? "")).at(-1);
		const refDay = planned?.start ?? actual?.start ?? toDay(fields.created);
		return {
			key: issue.key,
			space: fields.project.key,
			type: fields.issuetype?.name ?? "",
			summary: fields.summary ?? "",
			epicKey: epicOf(issue),
			sprintId: sprints.some((s) => s.id === lastSprint?.id) ? lastSprint.id : sprintAt(sprints, refDay),
			assignee: fields.assignee?.displayName ?? null,
			status: fields.status?.name ?? "",
			done: fields.status?.statusCategory?.key === "done",
			planned,
			actual,
		};
	});

	// sub-tasks stay out: their work shows in the parent ticket
	const issues = all.filter((_, i) => levels[i] === 0);
	const epics = all
		.filter((_, i) => levels[i] === 1)
		.map(({ key, space, summary, status, done, planned }) => ({
			key,
			space,
			summary,
			status,
			done,
			planned,
			actual: span(issues.filter((i) => i.epicKey === key)),
		}));

	await mkdir(path.dirname(out), { recursive: true });
	await writeFile(out, JSON.stringify({ generatedAt: new Date().toISOString(), milestones: MILESTONES, sprints, epics, issues }, null, "\t") + "\n");
	const planned = issues.filter((i) => i.planned).length;
	console.log(`gantt: ${issues.length} tickets (${planned} with planned dates), ${epics.length} epics, ${sprints.length} sprints -> public/gantt.json`);
} catch (error) {
	console.error(`gantt: ${error.message}`);
	process.exit(1);
}
