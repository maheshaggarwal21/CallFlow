"use client";

// The Agentive dialer settings (Codes tab). One set for "Everyone" and, if the owner wants, one set per rep that wins over it
// (client, 23 Dec 2026). The 10 slots merge "which statuses" and "in what order": slot 1 is called first. A lead takes the first
// slot it fits. "Overdue" = a callback more than 15 minutes late (the Leads page's Overdue). "Old leads" = leads that arrived between
// two days picked on a calendar; the rep gets them as well as their usual leads, whoever owns them.
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { R } from "@/components/report/kit";
import { api, fetcher } from "@/lib/api";
import DateRangeCalendar, { type DateRange } from "./DateRangeCalendar";
import { Btn, CodeChip, Modal, Switch, inputStyle, tdStyle } from "./kit";

type Slot = string | null;
type Cfg = {
  enabled: boolean; auto_advance: boolean; countdown_sec: number; start: string; end: string; no_hours_limit: boolean;
  max_per_hour: number | null; max_per_day: number | null; min_gap_min: number;
  pool: "shared" | "mine"; old_from: string | null; old_to: string | null; slots: Slot[];
};
const SLOT_COUNT = 10;
const DEFAULT: Cfg = {
  enabled: false, auto_advance: false, countdown_sec: 10, start: "09:00", end: "21:00", no_hours_limit: false, max_per_hour: null, max_per_day: null,
  min_gap_min: 30, pool: "shared", old_from: null, old_to: null, slots: ["overdue", "G", "D", "E", "Z", "A", null, null, null, null],
};
const EVERYONE = "all";
const keyOf = (target: string) => (target === EVERYONE ? "dialer" : `dialer_user:${target}`);

/** A number box that keeps what you type (clearing it and typing 10 gives 10, not 010); a wrong or empty entry goes back to the last good value when you leave the box. */
function NumInput({ value, onChange, label, min, max, blank = false, width = 90 }: { value: number | null; onChange: (n: number | null) => void; label: string; min: number; max: number; blank?: boolean; width?: number }) {
  const show = (v: number | null) => (v === null ? "" : String(v));
  const [text, setText] = useState(show(value));
  useEffect(() => setText(show(value)), [value]);
  return (
    <input type="number" inputMode="numeric" aria-label={label} min={min} max={max} value={text} placeholder={blank ? "No limit" : undefined}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        if (t === "" && blank) return onChange(null);
        const n = Number(t);
        if (t !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(Math.floor(n));
      }}
      onBlur={() => setText(show(value))} style={{ ...inputStyle, width }} />
  );
}

export default function DialerSettings({ values, codes, onSaved }: { values: Record<string, any>; codes: Record<string, { label: string; role?: string }>; onSaved: () => void }) {
  const { data: people } = useSWR<{ users: { id: string; name: string; role: string }[] }>("/crm/settings/dialer-users", fetcher);
  const [target, setTarget] = useState<string>(EVERYONE);   // whose settings are shown: Everyone, or one rep
  const stored = (t: string) => values[keyOf(t)] as Partial<Cfg> | undefined;
  // what a target shows: its own saved set, else (for a rep) the Everyone set, else the built-in defaults
  const loadFor = (t: string): Cfg => ({ ...DEFAULT, ...(values.dialer ?? {}), ...(t === EVERYONE ? {} : stored(t) ?? {}) });
  const [v, setV] = useState<Cfg>(() => loadFor(EVERYONE));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [copyFrom, setCopyFrom] = useState("");   // who the form was last filled from ("Copy settings from"), shown in its box
  const [range, setRange] = useState<DateRange | null>(null);   // the "Old leads" calendar; null = closed
  const { data: found, error: countErr } = useSWR<{ total: number; by_code: Record<string, number> }>(range?.to ? `/crm/settings/old-leads?from=${range.from}&to=${range.to}` : null, fetcher);
  const set = (p: Partial<Cfg>) => setV({ ...v, ...p });

  // switching to another rep (or after a save) loads that target's settings
  useEffect(() => { setV(loadFor(target)); setMsg(""); setCopyFrom(""); }, [target, values]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = target !== EVERYONE && !!stored(target);
  const name = target === EVERYONE ? "Everyone" : people?.users.find((u) => u.id === target)?.name ?? "this rep";

  const save = async (cfg: Cfg = v) => {
    setMsg(""); setBusy(true);
    try { await api.patch(`/crm/settings/values/${keyOf(target)}`, cfg); setV(cfg); setMsg("Saved"); onSaved(); return true; } catch (e) { setMsg((e as Error).message); return false; } finally { setBusy(false); }
  };
  const reset = async () => {
    setMsg(""); setBusy(true);
    try { await api.delete(`/crm/settings/values/${keyOf(target)}`); setMsg("Back to the Everyone settings"); onSaved(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };

  const letters = useMemo(() => Object.keys(codes).sort(), [codes]);
  // any status can go in any position; one that was in another position leaves it (that position becomes "not used")
  const setSlot = (i: number, x: Slot) => { const s = v.slots.map((y, j) => (x && j !== i && y === x ? null : y)); s[i] = x; set({ slots: s }); };
  const where = (x: string) => v.slots.indexOf(x);                       // the position a status holds now, -1 = none
  const optionLabel = (c: string) => `${c} · ${codes[c]?.label ?? c}`;

  const row = (k: string, val: React.ReactNode, hint?: string) => (
    <tr><td style={{ ...tdStyle, color: R.mute, width: 230, verticalAlign: "top" }}>{k}{hint && <div style={{ fontSize: 11.5, marginTop: 2 }}>{hint}</div>}</td>
      <td style={{ ...tdStyle, fontWeight: 600 }}>{val}</td></tr>);
  const line = (...xs: React.ReactNode[]) => <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{xs}</div>;
  const num = (value: number | null, onChange: (n: number | null) => void, label: string, min: number, max: number, blank = false) =>
    <NumInput value={value} onChange={onChange} label={label} min={min} max={max} blank={blank} />;

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
  const oldOn = !!v.old_from && !!v.old_to;
  const openCalendar = () => { setMsg(""); setRange({ from: v.old_from ?? "", to: v.old_to ?? "" }); };
  const callable = found ? Object.entries(found.by_code).reduce((n, [c, k]) => n + (v.slots.includes(c) ? k : 0), 0) : 0;

  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "12px 14px" }}>
      {/* the rep picker sits beside the heading (client, 23 Dec 2026) */}
      <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap", margin: "0 0 4px" }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>📞 Agentive dialer</h2>
        <select aria-label="Settings for" value={target} onChange={(e) => setTarget(e.target.value)} style={{ ...inputStyle, maxWidth: 260, fontWeight: 700 }}>
          <option value={EVERYONE}>Everyone (default)</option>
          {(people?.users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{stored(u.id) ? " · own settings" : ""}</option>)}
        </select>
        {target !== EVERYONE && (people?.users.length ?? 0) > 1 && (
          <div style={{ display: "grid", gap: 3 }}>
            <label htmlFor="dialer-copy-from" style={{ fontSize: 11.5, fontWeight: 700, color: R.mute, textTransform: "uppercase", letterSpacing: ".06em" }}>Copy settings from</label>
            <select id="dialer-copy-from" value={copyFrom} onChange={(e) => { setCopyFrom(e.target.value); if (e.target.value) setV(loadFor(e.target.value)); }} style={{ ...inputStyle, maxWidth: 240 }}>
              <option value="">Choose a rep…</option>
              <option value={EVERYONE}>Everyone (default)</option>
              {(people?.users ?? []).filter((u) => u.id !== target && stored(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>)}
      </div>
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: R.mute }}>
        {target === EVERYONE
          ? "The settings every rep starts from. A rep who needs their own: pick them above, change what they need and save. Changes apply at once."
          : copyFrom ? `Filled in from ${copyFrom === EVERYONE ? "Everyone" : people?.users.find((u) => u.id === copyFrom)?.name ?? "that rep"}. Press Save for ${name} to keep it.`
          : own ? `${name} has their own dialer settings. Changes apply at once.` : `${name} uses the Everyone settings. Saving here gives ${name} their own.`}</p>

      <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 780, fontSize: 13 }}><tbody>
        {row("Switched on", line(<Switch key="s" on={v.enabled} onChange={(x) => set({ enabled: x })} label="Dialer" />,
          <span key="t">{v.enabled ? "On: sees the dialer on the Leads page" : "Off: no dialer bar"}</span>))}
        {row("Auto-advance", line(<Switch key="s" on={v.auto_advance} onChange={(x) => set({ auto_advance: x })} label="Auto-advance" />,
          <span key="t">{v.auto_advance ? "On: when a call ends, the next lead is called after a countdown" : "Off: the rep presses Next lead each time"}</span>),
          "The rep can always Call now, Skip or Pause (to fill the form) during the countdown")}
        {row("Countdown", line(num(v.countdown_sec, (n) => set({ countdown_sec: n ?? 10 }), "Countdown seconds", 3, 30), <span key="t">seconds before an auto-advance call</span>))}
        {row("Dialer hours (IST)", line(
          <input key="a" type="time" aria-label="Dialer starts" value={v.start} disabled={v.no_hours_limit} onChange={(e) => set({ start: e.target.value })} style={{ ...inputStyle, width: 130, opacity: v.no_hours_limit ? 0.5 : 1 }} />, <span key="to">to</span>,
          <input key="b" type="time" aria-label="Dialer ends" value={v.end} disabled={v.no_hours_limit} onChange={(e) => set({ end: e.target.value })} style={{ ...inputStyle, width: 130, opacity: v.no_hours_limit ? 0.5 : 1 }} />,
          <span key="n" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Switch on={v.no_hours_limit} onChange={(x) => set({ no_hours_limit: x })} label="No time limit" /><span>No time limit</span></span>),
          v.no_hours_limit ? "Calls at any hour. Check Agentive's Fair Use rules on calling hours first" : "Outside these hours no lead is served")}
        {row("Calls per rep", line(num(v.max_per_hour, (n) => set({ max_per_hour: n }), "Calls per hour", 1, 1000, true), <span key="h">an hour,</span>,
          num(v.max_per_day, (n) => set({ max_per_day: n }), "Calls per day", 1, 5000, true), <span key="d">a day</span>),
          "Our own cap per rep. Leave empty for none: the half-yearly plan has no daily allowance")}
        {row("Which leads", <select aria-label="Lead pool" value={v.pool} onChange={(e) => set({ pool: e.target.value as Cfg["pool"] })} style={{ ...inputStyle, maxWidth: 320 }}>
          <option value="shared">Unassigned leads and the rep&apos;s own</option>
          <option value="mine">Only the rep&apos;s own leads</option></select>)}
        {row("Old leads", line(
          <Switch key="s" on={oldOn} onChange={(x) => (x ? openCalendar() : save({ ...v, old_from: null, old_to: null }))} label="Old leads" disabled={busy} />,
          oldOn ? <span key="t">{day(v.old_from!)} to {day(v.old_to!)}, any owner{" "}
            <button type="button" onClick={openCalendar} style={{ border: 0, background: "none", color: R.out, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>Change dates</button></span>
            : <span key="t">Off</span>),
          "Also call the leads that arrived between two dates, whoever they are assigned to")}
        {row("Calling order", <div style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px 12px" }}>{Array.from({ length: SLOT_COUNT }, (_, i) => {
            const cur = v.slots[i] ?? "";
            return <label key={i} style={{ display: "grid", gridTemplateColumns: "26px minmax(0,1fr)", alignItems: "center", gap: 8 }}>
              <span aria-hidden style={{ width: 24, height: 24, borderRadius: 12, background: cur ? R.out : "#e6dccd", color: cur ? "#fff" : R.mute, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800 }}>{i + 1}</span>
              <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                {cur && cur !== "overdue" && <CodeChip code={cur} />}
                <select aria-label={`Position ${i + 1}`} value={cur} onChange={(e) => setSlot(i, e.target.value || null)} style={{ ...inputStyle, padding: "6px 8px", minWidth: 0, flex: 1 }}>
                  <option value="">— not used —</option>
                  <option value="overdue">Overdue follow-ups{where("overdue") >= 0 && where("overdue") !== i ? ` (now at ${where("overdue") + 1})` : ""}</option>
                  {letters.map((c) => <option key={c} value={c}>{optionLabel(c)}{where(c) >= 0 && where(c) !== i ? ` (now at ${where(c) + 1})` : ""}</option>)}
                </select></span>
            </label>;
          })}</div>
          <div style={{ fontWeight: 400, fontSize: 12, color: R.mute }}>The number is the calling order: position 1 is called first. <b>A status in no position is never called.</b> A lead goes in the first position it fits; <b>Overdue</b> is a callback more than 15 minutes late. New leads count as Z. Closed or joined statuses (No guitar, Language issue, Not interested, Joined) are called only if you give them a position.</div>
        </div>)}
        {row("Same number again after", line(num(v.min_gap_min, (n) => set({ min_gap_min: n ?? 30 }), "Minutes between calls to one number", 0, 1440), <span key="t">minutes</span>))}
      </tbody></table>

      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
        <Btn onClick={() => save()} disabled={busy}>{busy ? "Saving…" : target === EVERYONE ? "Save dialer settings" : `Save for ${name}`}</Btn>
        {own && <Btn kind="ghost" onClick={reset} disabled={busy} title="Remove this rep's own settings: they use the Everyone settings again">Reset to Everyone</Btn>}
        {msg && <span role="status" style={{ fontSize: 13, color: /^(Saved|Back)/.test(msg) ? R.good : R.bad }}>{msg}</span>}
      </div>

      <Modal open={!!range} onClose={() => setRange(null)} label="Old leads" width={380} z={400}>
        {range && <div style={{ display: "grid", gap: 12 }}>
          <div aria-live="polite">
            <div style={{ fontSize: 11.5, fontWeight: 700, color: R.mute, textTransform: "uppercase", letterSpacing: ".06em" }}>Old leads</div>
            <div style={{ fontSize: 24, fontWeight: 800 }}>{!range.to ? "—" : countErr ? "Couldn't count" : found ? `${found.total.toLocaleString("en-IN")} lead${found.total === 1 ? "" : "s"}` : "Counting…"}</div>
            <div style={{ fontSize: 13, color: R.mute }}>{!range.from ? "Click the start date" : !range.to ? `From ${day(range.from)}. Now click the end date` : `${day(range.from)} to ${day(range.to)}`}</div>
            {range.to && found && <div style={{ fontSize: 13, color: R.mute }}>{callable.toLocaleString("en-IN")} have a status in this calling order; the rest are not called</div>}
          </div>
          <DateRangeCalendar value={range} onChange={setRange} max={today} />
          {msg && msg !== "Saved" && <span role="alert" style={{ fontSize: 13, color: R.bad }}>{msg}</span>}
          <div style={{ display: "flex", gap: 8 }}>
            <Btn kind="ghost" onClick={() => setRange(null)}>Cancel</Btn>
            <Btn style={{ flex: 1 }} disabled={!range.to || busy} onClick={async () => { if (await save({ ...v, old_from: range.from, old_to: range.to })) setRange(null); }}>{busy ? "Saving…" : `Save for ${name}`}</Btn>
          </div>
        </div>}
      </Modal>
    </section>
  );
}
