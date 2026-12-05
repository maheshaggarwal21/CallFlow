// Silent-office alert (client, 21 Nov 2026): Office 2's KoreCall stopped uploading at 09:44 and nobody knew until 15:35.
// Office 1 = lines 01–04, Office 2 = lines 05–08 (the client's own lines). Checked 09:00–18:00 IST on working days.
// 2 Dec 2026 (client): 15 min without a recording is an alert, whatever the other office is doing (there are no
// breaks with nobody calling); the same rule drives the email and the reps' popup.
export const OFFICE_LINES = { 1: ["01", "02", "03", "04"], 2: ["05", "06", "07", "08"] } as const;
/** Which office's KoreCall made a file: "{pbx}-{own line}-…" goes by the own line, the old "{pbx}--…" is Office 1. */
export function officeOfFile(key: string): 1 | 2 {
  const m = key.split("/").pop()!.match(/^(\d{2})-(\d*)-/);
  return m && Number(m[2] || m[1]) >= 5 ? 2 : 1;
}
export const WATCH_FROM = "09:00";
export const WATCH_TO = "18:00";
const MIN = 60_000;
export const SILENT_MS = 15 * MIN;
/** The office a line belongs to (01–04 → 1, 05–08 → 2). */
export const officeOfLine = (line: string): 1 | 2 => (Number(line) >= 5 ? 2 : 1);

export type Who = "1" | "2" | "both";
export type Alerted = Partial<Record<Who, boolean>>;
export type Action = { kind: "silent" | "back"; who: Who; since: number };

/** Since when each office has been quiet, if for SILENT_MS or more (else null); quiet time starts at `dayStart`. */
export function quietSince(now: number, dayStart: number, last1: number | null, last2: number | null): Record<"1" | "2", number | null> {
  const s1 = Math.max(last1 ?? 0, dayStart), s2 = Math.max(last2 ?? 0, dayStart);
  return { "1": now - s1 >= SILENT_MS ? s1 : null, "2": now - s2 >= SILENT_MS ? s2 : null };
}

/**
 * What to mail now. `last1`/`last2` = latest upload today (ms) or null; quiet time counts from `dayStart` (09:00)
 * at the earliest, so the night doesn't count. One mail when a problem starts, one when it ends.
 */
export function decide(now: number, dayStart: number, last1: number | null, last2: number | null, alerted: Alerted): Action[] {
  const since1 = Math.max(last1 ?? 0, dayStart);
  const since2 = Math.max(last2 ?? 0, dayStart);
  const out: Action[] = [];

  const q = quietSince(now, dayStart, last1, last2);
  const bothQuiet = q["1"] !== null && q["2"] !== null;
  if (bothQuiet && !alerted.both) out.push({ kind: "silent", who: "both", since: Math.max(since1, since2) });
  if (!bothQuiet && alerted.both) out.push({ kind: "back", who: "both", since: Math.max(since1, since2) });

  for (const [who, since] of [["1", since1], ["2", since2]] as const) {
    const quiet = q[who] !== null;
    if (quiet && !alerted[who] && !alerted.both && !bothQuiet) out.push({ kind: "silent", who, since });
    if (!quiet && alerted[who]) out.push({ kind: "back", who, since });
  }
  return out;
}
