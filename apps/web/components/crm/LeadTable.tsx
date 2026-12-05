"use client";

// Lead rows for the Leads page: the client's columns, one row per lead, click to open the form.
// With `edit`, Assigned to / Status / Amount / Guitar / Last contacted / Next follow-up change right in the row (client, 8 Nov, 10 Nov).
import { eClr } from "@/lib/colors";
import { createContext, useContext, useState, type CSSProperties, type MouseEvent } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import { R } from "@/components/report/kit";
import { aiHolding, amountInput, leadAmount, DUE_WINDOW_MS, groupPhone, openWati, NEW_CODE, type CodeMeta, type LeadRow, type WatiTemplates } from "@/lib/crm";
import { WatiIcon, WhatsAppIcon } from "@/components/ui/WABtn";
import { CodeChip, Tag, tdStyle, thStyle } from "./kit";
import { Icon } from "./icons";

export type SortState = { sort: string; dir: "asc" | "desc" };

/** The lead this person is working on (client, 20 Nov 2026): stays highlighted, like a selected row in Google Sheets,
 *  until they touch another lead. The Leads page provides it; each browser has its own. */
/** Someone on the Leads tab and the lead they are on (client, 1 Dec 2026: faces like Google Sheets). */
export type Present = { id: string; name: string; color: string | null; color_index: number; me: boolean; lead: { id: string; lead_code: string; name: string | null } | null;
  /** OmniDim, the after-5pm AI (client, 1 Dec 2026), and how many leads it holds */
  ai?: boolean; holding?: number };
export const presentColor = (p: Present) => p.color || eClr(p.color_index).t;
/** lead id → the other people on it */
const AI_LABEL: Record<string, string> = { interested: "interested, link sent", follow_up: "call later", not_interested: "not interested", unreachable: "no answer", unclear: "unclear / not reached" };
export const PresentOn = createContext<Map<string, Present[]>>(new Map());
export const ActiveLead = createContext<{ id: string | null; set: (id: string) => void }>({ id: null, set: () => {} });

const IST = "Asia/Kolkata";
// 20/11/2026 above, 16:41:18 below (client, 20 Nov 2026)
const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "2-digit", year: "numeric" });
const actBtn: CSSProperties = { width: 24, height: 24, borderRadius: 8, border: `1px solid ${R.line}`, background: R.card, color: R.ink,
  display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0, textDecoration: "none" };
// #, Received, Name, Contact, Assigned to (representative), Status, Amount, Guitar, Class time, Last contacted, Next follow-up, Follow-up alert, Actions
// (sums to the table's width on a 1440 px screen; wider screens share out the extra)
// 1106px in all = fits a 1440px screen beside the sidebar (it used to be 1210, which hid Follow-up alert behind Actions);
// Actions holds WhatsApp, WATI and Open (24px each); the alert column has room for ✓ Done
// "9:00 am – 10:00 am" → "9am–10am" so the whole slot fits its column (client, 21 Nov 2026); the full text stays on hover
export const shortSlot = (s: string) => s.replace(/:00(?=\s*[ap]m)/gi, "").replace(/\s+([ap]m)/gi, "$1").replace(/\s*[–-]\s*/g, "–");
const COL_PX = [48, 84, 136, 108, 96, 52, 56, 48, 80, 84, 88, 130, 96];
// Actions stays visible while the table scrolls sideways; its cell needs the row's own background
const STICKY_CSS = `
  .crm-sticky{position:sticky;right:0;z-index:1;box-shadow:-8px 0 10px -8px rgba(43,33,24,.18)}
  th.crm-sticky{background:${R.soft}}
  .crm-row .crm-sticky{background:${R.card}}
  .crm-row:hover .crm-sticky{background:${R.soft}}
  .crm-due .crm-sticky{background:#fff4dc}
  .crm-row.crm-active td,.crm-row.crm-active:hover td,.crm-row.crm-active .crm-sticky{background:#e3edfd}
  .crm-row.crm-active td:first-child{box-shadow:inset 3px 0 0 #2f6fd6}
  .crm-edit{position:relative;cursor:pointer}
  .crm-edit:hover{box-shadow:inset 0 0 0 1.5px ${R.gold};border-radius:8px}
  .crm-edit:focus-within{box-shadow:inset 0 0 0 2px ${R.gold};border-radius:8px}
  .crm-edit input.crm-typed:focus{opacity:1!important;background:${R.card};border-radius:8px;padding:0 11px;font:inherit;outline:none}`;
// An invisible native control over the cell: the cell keeps its look, a click opens the picker (a typed field shows itself while focused)
const OVERLAY: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", border: 0, padding: 0 };
const stop = (e: MouseEvent) => e.stopPropagation();
/** "YYYY-MM-DDTHH:mm" in IST, for a datetime-local picker (its value is read back as IST too). */
const istLocal = (d: string) => new Date(d).toLocaleString("sv-SE", { timeZone: IST, hour12: false }).slice(0, 16).replace(" ", "T");

export type TableEdit = {
  reps: { id: string; name: string; color?: string | null }[];
  codes: CodeMeta[];
  /** "Edit Leads": Amount and Guitar change in the row too (client, 16 Nov 2026); without it they are read-only */
  details: boolean;
  patch: (l: LeadRow, p: { assigned_to?: string | null; has_guitar?: boolean | null; next_followup_at?: string; amount?: number | null; last_contacted_at?: string; followed_up?: true }) => void;
  /** true once saved; false = not saved (the row goes back to its status) */
  status: (l: LeadRow, code: string) => Promise<boolean>;
};
const NAME_CLAMP: CSSProperties = { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere", wordBreak: "break-word" };
const time = (d: string) => new Date(d).toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** Callbacks: "Due in 5 min" / "Due now" (blinks) or "Overdue"; no-contact retries whose wait is over: "Retry due". */
export function followUpAlert(l: LeadRow, now: number): { text: string; tone: "gold" | "bad" | "neu" } | null {
  if (!l.next_followup_at) return null;
  const diff = new Date(l.next_followup_at).getTime() - now;
  if (l.status === "retry") return diff <= 0 ? { text: "Retry due", tone: "neu" } : null;
  if (l.status !== "callback" || diff > DUE_WINDOW_MS) return null;
  if (-diff >= DUE_WINDOW_MS) return { text: "Overdue", tone: "bad" };
  return { text: diff > 60_000 ? `Due in ${Math.round(diff / 60_000)} min` : "Due now", tone: "gold" };
}

export default function LeadTable({ rows, onOpen, now, meId, sort, onSort, start = 1, serialFrom, newSince, edit, empty = "No leads here" }: {
  rows: LeadRow[]; onOpen: (id: string) => void; now: number; meId: string;
  sort?: SortState; onSort?: (s: SortState) => void; start?: number; empty?: string;
  /** Numbers count down from here (newest lead = highest number), else up from `start`. */
  serialFrom?: number;
  /** Leads received after this time get a "new" tag. */
  newSince?: number;
  edit?: TableEdit;
}) {
  const [watiErr, setWatiErr] = useState("");
  const active = useContext(ActiveLead);
  const presentOn = useContext(PresentOn);
  // A picked status shows at once and stays until the row comes back saved (version moves on) or the save fails;
  // before, the cell snapped back to the old status until the refresh, which looked like the change didn't take
  const [picked, setPicked] = useState<Record<string, { code: string; version: number }>>({});
  const pickStatus = async (l: LeadRow, code: string) => {
    setPicked((x) => ({ ...x, [l.id]: { code, version: l.version } }));
    if (!(await edit!.status(l, code))) setPicked((x) => { const { [l.id]: _, ...rest } = x; return rest; });
  };
  // same request as the lead form's template sender (SWR shares it); no WATI set up = no WATI button
  const { data: wati } = useSWR<WatiTemplates>("/crm/wati/templates", fetcher, { revalidateOnFocus: false });
  const watiOn = !!(wati?.configured && wati.inbox);
  if (!rows.length) return <p style={{ margin: "6px 2px 0", color: R.mute, fontSize: 13 }}>{empty}</p>;
  const head = (label: string, key?: string, style?: CSSProperties) => {
    const on = sort && key && sort.sort === key;
    const click = key && onSort ? () => onSort({ sort: key, dir: on && sort!.dir === "desc" ? "asc" : "desc" }) : undefined;
    return (
      <th key={label} className={label === "Actions" ? "crm-sticky" : undefined} style={{ ...thStyle, whiteSpace: "normal", padding: "6px 8px", ...style, cursor: click ? "pointer" : "default" }} onClick={click}
        aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}>
        {label}{on ? (sort!.dir === "asc" ? " ↑" : " ↓") : ""}
      </th>
    );
  };
  return (
    <div style={{ overflowX: "auto" }}>
      <style>{STICKY_CSS}</style>
      {watiErr && <p role="alert" style={{ margin: "0 2px 8px", color: R.bad, fontSize: 13 }}>WATI: {watiErr}</p>}
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5, tableLayout: "fixed", minWidth: COL_PX.reduce((a, b) => a + b, 0) }}>
        {/* Fixed widths so every section lines up; narrower screens scroll sideways with Actions pinned */}
        <colgroup>{COL_PX.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead><tr>
          {head("#")}{head("Received", "created_at")}{head("Name", "name")}{head("Contact")}{head("Assigned to")}{head("Status", "status")}
          {head("Amount")}{head("Guitar")}{head("Class time")}{head("Last contacted", "last_contacted_at")}{head("Next follow-up", "next_followup_at")}{head("Follow-up alert")}{head("Actions")}
        </tr></thead>
        <tbody>
          {rows.map((l, i) => {
            // tight rows like the Google Sheet (client, 20 Nov 2026)
            const td = (extra?: CSSProperties): CSSProperties => ({ ...tdStyle, padding: "3px 8px", lineHeight: 1.25, ...extra });
            const alert = followUpAlert(l, now);
            const hasF = ["retry", "callback"].includes(l.status);
            const f = l.next_followup_at && hasF ? l.next_followup_at : null;
            const repColor = edit?.reps.find((r) => r.id === l.assigned_to)?.color ?? undefined;
            const here = presentOn.get(l.id) ?? [];
            const pick = picked[l.id]?.version === l.version ? picked[l.id].code : null;
            return (
              <tr key={l.id} data-lead={l.id} className={`crm-row${alert && alert.tone === "gold" ? " crm-due" : ""}${active.id === l.id ? " crm-active" : ""}`} tabIndex={0}
                style={{ cursor: "pointer", ...(here.length ? { outline: `2px solid ${presentColor(here[0])}`, outlineOffset: -2 } : {}) }}
                aria-selected={active.id === l.id}
                // capture: also counts touches on the row's own controls (status, assigned, Done, WhatsApp…), which stop the click
                onPointerDownCapture={() => active.set(l.id)} onFocusCapture={() => active.set(l.id)}
                onClick={() => onOpen(l.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(l.id)}>
                <td style={td({ color: R.mute, fontSize: 12, fontVariantNumeric: "tabular-nums" })}>{serialFrom !== undefined ? serialFrom - i : start + i}</td>
                <td style={td({ fontSize: 12.5, whiteSpace: "nowrap" })}>{day(l.created_at)}<div style={{ color: R.mute, fontSize: 11.5 }}>{time(l.created_at)}</div></td>
                <td style={td({ overflow: "hidden" })}>
                  {/* Sheet names can be long strings with no spaces or decorative Unicode: wrap anywhere, 2 lines max */}
                  <b title={l.name} style={NAME_CLAMP}>{l.name || "Unnamed"}</b>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 }}>
                    {here.map((p) => <span key={p.id} title={`${p.name} is on this lead`} style={{ background: presentColor(p), color: "#fff", borderRadius: 4,
                      padding: "0 5px", fontSize: 11, fontWeight: 700, lineHeight: "16px" }}>{p.name.split(" ")[0]}</span>)}
                    {newSince !== undefined && new Date(l.created_at).getTime() > newSince && <Tag tone="ok" title="Arrived while this page was open">new</Tag>}
                    {l.tags?.includes("re-enquired") && <Tag tone="gold">re-enquired</Tag>}
                    {l.locked_by_name && l.locked_by !== meId && (aiHolding(l)
                      ? <Tag tone="gold" title="OmniDim (the AI) is handling this lead after 5 pm; it comes back to the reps when it is done">🤖 OmniDim handling</Tag>
                      : <Tag title={`${l.locked_by_name} has this lead open`}>🔒 {l.locked_by_name.split(" ")[0]}</Tag>)}
                    {l.ai_status && !["queued", "skipped"].includes(l.ai_status) && <Tag title={`OmniDim AI call: ${AI_LABEL[l.ai_status] ?? l.ai_status}. Details in the lead's history.`}>🤖 AI</Tag>}
                  </div>
                </td>
                {/* the "times in the database" badge is on the lead form only (client, 17 Nov 2026) */}
                <td style={td({ fontWeight: 700, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" })}>{groupPhone(l.phone10)}</td>
                <td className={edit ? "crm-edit" : undefined} style={td({ fontSize: 12.5, overflowWrap: "anywhere" })} onClick={edit && stop}>
                  {l.assigned_to_name ? <span style={repColor ? { color: repColor, fontWeight: 700 } : undefined}>{l.assigned_to_name}</span>
                    : aiHolding(l) ? <span title="OmniDim (the AI) is calling this lead">🤖 OmniDim</span> : <span style={{ color: "#c2b39c" }}>—</span>}
                  {edit && <select aria-label={`Assigned to for ${l.name}`} value={l.assigned_to ?? ""} style={OVERLAY}
                    onChange={(e) => edit.patch(l, { assigned_to: e.target.value || null })}>
                    <option value="">— Not assigned —</option>
                    {edit.reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>}
                </td>
                <td className={edit ? "crm-edit" : undefined} style={td()} onClick={edit && stop}>
                  {/* The letter only, in its colour; the full name on hover (client, 8 Nov) */}
                  {pick ? <span title={edit?.codes.find((c) => c.code === pick)?.label}><CodeChip code={pick} /></span>
                    : l.status === "dropped" && !l.current_code ? <Tag tone="neu">Dropped</Tag>
                    : l.status === "new" || !l.current_code ? <span title={`${NEW_CODE} · New`}><CodeChip code={NEW_CODE} /></span>
                    : <span title={edit?.codes.find((c) => c.code === l.current_code)?.label}><CodeChip code={l.current_code} /></span>}
                  {edit && <select aria-label={`Status for ${l.name}`} value={pick ?? (l.status === "new" ? "" : l.current_code ?? "")} style={OVERLAY}
                    onChange={(e) => e.target.value && pickStatus(l, e.target.value)}>
                    <option value="">{l.status === "new" ? `${NEW_CODE} · New: choose a status` : "Choose a status"}</option>
                    {edit.codes.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.label}</option>)}
                  </select>}
                </td>
                <td className={edit?.details ? "crm-edit" : undefined} style={td({ fontSize: 12.5 })} onClick={edit?.details ? stop : undefined}>
                  {leadAmount(l.amount)}
                  {edit?.details && <input key={l.version} type="number" min={0} inputMode="decimal" placeholder="299 · 0 = Free" className="crm-typed" aria-label={`Amount for ${l.name}`}
                    defaultValue={l.amount == null ? "" : Number(l.amount)} style={OVERLAY}
                    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = l.amount == null ? "" : String(Number(l.amount)); e.currentTarget.blur(); } }}
                    onBlur={(e) => { const v = amountInput(e.target.value); if (v !== (l.amount == null ? null : Number(l.amount))) edit.patch(l, { amount: v }); }} />}
                </td>
                <td className={edit?.details ? "crm-edit" : undefined} style={td({ fontSize: 12.5, fontWeight: 600, color: l.has_guitar ? R.good : l.has_guitar === false ? R.bad : "#c2b39c" })} onClick={edit?.details ? stop : undefined}>
                  {l.has_guitar == null ? "—" : l.has_guitar ? "Yes" : "No"}
                  {edit?.details && <select aria-label={`Guitar for ${l.name}`} value={l.has_guitar == null ? "" : l.has_guitar ? "yes" : "no"} style={OVERLAY}
                    onChange={(e) => edit.patch(l, { has_guitar: e.target.value === "" ? null : e.target.value === "yes" })}>
                    <option value="">—</option><option value="yes">Yes</option><option value="no">No</option>
                  </select>}</td>
                {/* the Meta form's answer, as the student picked it (client, 16 Nov 2026) */}
                <td style={td({ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: l.preferred_class_time ? R.ink : "#c2b39c" })}
                  title={l.preferred_class_time ?? undefined}>{l.preferred_class_time ? shortSlot(l.preferred_class_time) : "—"}</td>
                {/* Set automatically when a status is saved; can be corrected here (not into the future) */}
                <td className={edit ? "crm-edit" : undefined} style={td({ fontSize: 12.5, whiteSpace: "nowrap" })} onClick={edit && stop}>
                  {l.last_contacted_at ? <>{day(l.last_contacted_at)}<div style={{ color: R.mute, fontSize: 11.5 }}>{time(l.last_contacted_at)}</div></> : "—"}
                  {edit && <input key={l.version} type="datetime-local" aria-label={`Last contacted for ${l.name}`} max={istLocal(new Date(now).toISOString())}
                    defaultValue={l.last_contacted_at ? istLocal(l.last_contacted_at) : ""} style={OVERLAY}
                    onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* older browsers open it on focus */ } }}
                    onBlur={(e) => { const v = e.target.value; if (v && v !== (l.last_contacted_at ? istLocal(l.last_contacted_at) : "")) edit.patch(l, { last_contacted_at: `${v}:00+05:30` }); }} />}
                </td>
                {/* Editable when the status has a follow-up (retry / callback), also with no date yet: a status saved from this table needs none */}
                <td className={edit && hasF ? "crm-edit" : undefined} style={td({ fontSize: 12.5, whiteSpace: "nowrap" })} onClick={edit && hasF ? stop : undefined}
                  title={edit && !hasF ? "Choose a status with a follow-up first" : undefined}>
                  {f ? <><b>{day(f)}</b><div style={{ fontWeight: 700, fontSize: 12 }}>{time(f)}</div></> : "—"}
                  {edit && hasF && <input key={l.version} type="datetime-local" aria-label={`Next follow-up for ${l.name}`} defaultValue={f ? istLocal(f) : ""} style={OVERLAY}
                    onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* older browsers open it on focus */ } }}
                    onBlur={(e) => { const v = e.target.value; if (v && v !== (f ? istLocal(f) : "")) edit.patch(l, { next_followup_at: `${v}:00+05:30` }); }} />}
                </td>
                <td style={td()} onClick={alert && edit ? stop : undefined}>
                  {alert ? <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                    <Tag tone={alert.tone}>{alert.tone === "gold" ? "🔔 " : ""}{alert.text}</Tag>
                    {/* Done (client, 20 Nov 2026): followed up now; same status, the lead goes back to All leads */}
                    {edit && <button type="button" className="crm-btn" title="Mark this follow-up done: same status, back to All leads, noted in the history"
                      aria-label={`Follow-up done for ${l.name}`} onClick={() => edit.patch(l, { followed_up: true })}
                      style={{ border: `1px solid ${R.good}`, background: "#e5efe0", color: R.good, borderRadius: 6, padding: "1px 6px", fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>✓ Done</button>}
                  </span> : <span style={{ color: "#c2b39c" }}>—</span>}</td>
                <td className="crm-sticky" style={td({ whiteSpace: "nowrap" })} onClick={(e) => e.stopPropagation()}>
                  <span style={{ display: "inline-flex", gap: 4 }}>
                    <a className="crm-btn" style={{ ...actBtn, color: "#1fa855" }} href={`https://wa.me/91${l.phone10}`} target="_blank" rel="noopener noreferrer"
                      title="Chat on WhatsApp" aria-label={`WhatsApp ${l.name}`}><WhatsAppIcon size={15} /></a>
                    {watiOn && <button className="crm-btn" style={actBtn} title="Open this chat in WATI" aria-label={`Open ${l.name} in WATI`}
                      onClick={() => { setWatiErr(""); openWati(l.id).then((hint) => hint && setWatiErr(hint)).catch((e) => setWatiErr((e as Error).message)); }}><WatiIcon size={17} /></button>}
                    <button className="crm-btn" style={{ ...actBtn, color: R.out }} onClick={() => onOpen(l.id)} title="Open lead form" aria-label={`Open lead form for ${l.name}`}>
                      <Icon name="open" size={15} /></button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
