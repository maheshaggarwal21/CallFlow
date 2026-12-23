"use client";

// One month of days to pick a range on: the first click is the start, the second the end (client, 23 Dec 2026).
// Days are plain "YYYY-MM-DD" texts, so no time zone can shift them.
import { useState } from "react";
import { R } from "@/components/report/kit";
import { inputStyle } from "./kit";

export type DateRange = { from: string; to: string };   // "" = not picked yet
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default function DateRangeCalendar({ value, onChange, max }: { value: DateRange; onChange: (r: DateRange) => void; max: string }) {
  const [[y, m], setMonth] = useState(() => { const [a, b] = (value.to || max).split("-").map(Number); return [a, b - 1]; });
  const go = (d: number) => { const n = new Date(Date.UTC(y, m + d, 1)); setMonth([n.getUTCFullYear(), n.getUTCMonth()]); };
  const pick = (d: string) => onChange(!value.from || value.to ? { from: d, to: "" } : d < value.from ? { from: d, to: value.from } : { from: value.from, to: d });
  const [maxY, maxM] = [Number(max.slice(0, 4)), Number(max.slice(5, 7)) - 1];
  const lead = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;                 // empty cells before the 1st, weeks start on Monday
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const nav = { width: 34, height: 34, borderRadius: 9, border: `1px solid ${R.line}`, background: R.card, cursor: "pointer", fontSize: 16, fontFamily: "inherit", color: R.ink } as const;
  const atMax = y > maxY || (y === maxY && m >= maxM);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" aria-label="Previous month" onClick={() => go(-1)} style={nav}>‹</button>
        <select aria-label="Month" value={m} onChange={(e) => setMonth([y, Number(e.target.value)])} style={{ ...inputStyle, flex: 1 }}>
          {MONTHS.map((n, i) => <option key={n} value={i}>{n}</option>)}</select>
        <select aria-label="Year" value={y} onChange={(e) => setMonth([Number(e.target.value), m])} style={{ ...inputStyle, width: 96 }}>
          {Array.from({ length: 6 }, (_, i) => maxY - i).map((n) => <option key={n}>{n}</option>)}</select>
        <button type="button" aria-label="Next month" onClick={() => go(1)} disabled={atMax} style={{ ...nav, opacity: atMax ? 0.4 : 1 }}>›</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", rowGap: 3, textAlign: "center" }}>
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} style={{ fontSize: 11, fontWeight: 700, color: R.mute, padding: "4px 0" }}>{d}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`e${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const d = iso(y, m, i + 1);
          const edge = d === value.from || d === value.to;
          const inside = !!value.to && d > value.from && d < value.to;
          const off = d > max;
          return <button key={d} type="button" disabled={off} onClick={() => pick(d)} aria-label={`${i + 1} ${MONTHS[m]} ${y}`} aria-pressed={edge || inside}
            style={{ height: 36, border: 0, borderRadius: edge ? 9 : 0, background: edge ? R.out : inside ? "#f8e0cf" : "transparent", color: edge ? "#fff" : off ? "#c9bfb1" : R.ink,
              fontWeight: edge ? 800 : 500, fontSize: 13.5, fontFamily: "inherit", cursor: off ? "default" : "pointer" }}>{i + 1}</button>;
        })}
      </div>
    </div>
  );
}
