import { useEffect, useState } from "react";

/** Dates are "YYYY-MM-DD"; end is null while the work is still open. */
export type DateRange = { start: string; end: string | null };

export type GanttIssue = {
	key: string;
	/** Jira space key, e.g. "SWE" or "C8" */
	space: string;
	type: string;
	summary: string;
	epicKey: string | null;
	sprintId: number | null;
	assignee: string | null;
	status: string;
	done: boolean;
	/** Start date -> Due date from Jira, null if no Due date */
	planned: { start: string; end: string } | null;
	/** first move to "in progress" -> move to "done", from the Jira changelog */
	actual: DateRange | null;
};

export type GanttEpic = Omit<GanttIssue, "type" | "epicKey" | "sprintId" | "assignee">;

export type Sprint = { id: number; name: string; start: string; end: string; state: string };

export type Milestone = { name: string; date: string };

export type Gantt = {
	generatedAt: string;
	milestones: Milestone[];
	sprints: Sprint[];
	epics: GanttEpic[];
	issues: GanttIssue[];
};

/** "missing": no gantt.json, i.e. the build ran without the Jira secrets. */
export type GanttState =
	| { status: "loading"; gantt: null }
	| { status: "missing"; gantt: null }
	| { status: "error"; gantt: null }
	| { status: "ready"; gantt: Gantt };

const GANTT_URL = `${import.meta.env.BASE_URL}gantt.json`;

export function useGantt(): GanttState {
	const [state, setState] = useState<GanttState>({ status: "loading", gantt: null });

	useEffect(() => {
		const controller = new AbortController();

		fetch(GANTT_URL, { signal: controller.signal })
			.then((response) => {
				if (response.status === 404) return null;
				if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
				// the dev server answers unknown paths with index.html
				if (!response.headers.get("content-type")?.includes("json")) return null;
				return response.json() as Promise<Gantt>;
			})
			.then((gantt) => {
				if (!gantt) return setState({ status: "missing", gantt: null });
				if (!Array.isArray(gantt.issues) || !Array.isArray(gantt.sprints)) throw new Error("Malformed gantt.json");
				setState({ status: "ready", gantt });
			})
			.catch((error) => {
				if (error.name === "AbortError") return;
				console.error("Error fetching gantt:", error);
				setState({ status: "error", gantt: null });
			});

		return () => controller.abort();
	}, []);

	return state;
}
