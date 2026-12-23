"use client";

// The Agentive dialer settings (Codes tab). One set for "Everyone" and, if the owner wants, one set per rep that wins over it
// (client, 23 Dec 2026). The 10 slots merge "which statuses" and "in what order": slot 1 is called first. A lead takes the first
// slot it fits. "Overdue" = a callback more than 15 minutes late (the Leads page's Overdue). "Old leads" = the leads that arrived in
// the N days before the day it was set (23 Dec, 30 days = 23 Nov to 23 Dec), whoever owns them; later leads are not in it.
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { R } from "@/components/report/kit";
import { api, fetcher } from "@/lib/api";
import { Btn, CodeChip, Modal, Switch, inputStyle, tdStyle } from "./kit";

type Slot = string | null;
type Cfg = {
  enabled: boolean; auto_advance: boolean; countdown_sec: number; start: string; end: string; no_hours_limit: boolean;
  max_per_hour: number | null; max_per_day: number | null; min_gap_min: number;
  pool: "shared" | "mine" | "old"; old_days: number | null; old_since: string | null; slots: Slot[];
};
const SLOT_COUNT = 10;
const DEFAULT: Cfg = {
  enabled: false, auto_advance: false, countdown_sec: 10, start: "09:00", end: "21:00", no_hours_limit: false, max_per_hour: null, max_per_day: null,
  min_gap_min: 30, pool: "shared", old_days: null, old_since: null, slots: ["overdue", "G", "D", "E", "Z", "A", null, null, null, null],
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
  const [oldBox, setOldBox] = useState(false);          // the "Old leads" side dialog
  const [oldDraft, setOldDraft] = useState<number | null>(30);
  const set = (p: Partial<Cfg>) => setV({ ...v, ...p });

  // switching to another rep (or after a save) loads that target's settings
  useEffect(() => { setV(loadFor(target)); setMsg(""); setCopyFrom(""); }, [target, values]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = target !== EVERYONE && !!stored(target);
  const name = target === EVERYONE ? "Everyone" : people?.users.find((u) => u.id === target)?.name ?? "this rep";

  const save = async () => {
    setMsg(""); setBusy(true);
    try { await api.patch(`/crm/settings/values/${keyOf(target)}`, v); setMsg("Saved"); onSaved(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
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

  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "?");
  const poolText = `Old leads · ${v.old_days ?? "?"} days back from ${day(v.old_since)}, any owner`;
  const pickPool = (x: Cfg["pool"]) => {
    if (x === "old") { setOldDraft(v.old_days ?? 30); setOldBox(true); return; }   // the number is asked in a side dialog
    set({ pool: x });
  };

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
        {row("Which leads", line(
          <select key="p" aria-label="Lead pool" value={v.pool} onChange={(e) => pickPool(e.target.value as Cfg["pool"])} style={{ ...inputStyle, maxWidth: 320 }}>
            <option value="shared">Unassigned leads and the rep&apos;s own</option>
            <option value="mine">Only the rep&apos;s own leads</option>
            <option value="old">Old leads (any owner)…</option></select>,
          v.pool === "old" && <span key="o" style={{ fontWeight: 400 }}>{poolText} <button type="button" onClick={() => { setOldDraft(v.old_days ?? 30); setOldBox(true); }}
            style={{ border: 0, background: "none", color: R.out, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>Change</button></span>),
          v.pool === "old" ? "The leads that arrived in those days, whoever owns them. Leads that arrive after the day it was set are not in it" : undefined)}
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
        <Btn onClick={save} disabled={busy}>{busy ? "Saving…" : target === EVERYONE ? "Save dialer settings" : `Save for ${name}`}</Btn>
        {own && <Btn kind="ghost" onClick={reset} disabled={busy} title="Remove this rep's own settings: they use the Everyone settings again">Reset to Everyone</Btn>}
        {msg && <span role="status" style={{ fontSize: 13, color: /^(Saved|Back)/.test(msg) ? R.good : R.bad }}>{msg}</span>}
      </div>

      {/* "Old leads" asks for its number of days in a small dialog */}
      <Modal open={oldBox} onClose={() => setOldBox(false)} label="Old leads" width={380} z={400}>
        <div style={{ display: "grid", gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Old leads</h3>
          <p style={{ margin: 0, fontSize: 13, color: R.mute }}>Give this rep every lead that arrived in the last days below, counted back from today ({day(new Date().toISOString())}), whoever it is assigned to. Leads that arrive after today are not in it.</p>
          <label style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 600 }}>Leads from the last
            <NumInput value={oldDraft} onChange={setOldDraft} label="Days back" min={1} max={3650} width={90} /> days</label>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <Btn kind="ghost" onClick={() => setOldBox(false)}>Cancel</Btn>
            <Btn onClick={() => { if (oldDraft) { set({ pool: "old", old_days: oldDraft, old_since: new Date().toISOString() }); setOldBox(false); } }} disabled={!oldDraft}>Use old leads</Btn>
          </div>
        </div>
      </Modal>
    </section>
  );
}
