"use client";

// The call controls inside the lead form, above "Basic details" (client, 22 Dec 2026). The form's header and this bar stay put
// while the form scrolls. Call → Mute / Hold / Hang up and the lead's volume side by side; the floating call box only
// shows when no lead form with this bar is open.
import { useEffect, useState } from "react";
import { R } from "@/components/report/kit";
import { callActions, setCallSnap, useCall } from "@/lib/callStore";
import { Icon } from "./icons";

const btn = (color?: string, solid = false) => ({
  display: "inline-flex", alignItems: "center", gap: 7, height: 38, padding: "0 16px", borderRadius: 10, cursor: "pointer", fontFamily: "inherit", fontWeight: 800, fontSize: 14,
  border: `1px solid ${color ?? R.line}`, background: solid ? color : R.card, color: solid ? "#fff" : color ?? R.ink,
}) as const;

export default function CallBar({ lead }: { lead: { id: string; name: string | null; phone10: string } }) {
  const c = useCall();
  useEffect(() => { setCallSnap({ barLead: lead.id }); return () => setCallSnap({ barLead: null }); }, [lead.id]);
  // an incoming call from this lead (the call box answered it, or the rep did in the panel)
  const inb = c.inbound && (c.inbound.leadId === lead.id || c.inbound.phone10 === lead.phone10) ? c.inbound : null;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (inb?.state !== "talking") return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [inb?.state]);
  const mine = c.lead?.id === lead.id && !!c.call || (c.lead?.id === lead.id && !!c.error);
  const other = !!c.lead && c.lead.id !== lead.id && c.live && c.call?.state !== "hanging_up";   // a closing call does not block the next one
  const ringing = mine && c.call?.state === "member_ringing";
  const connected = mine && c.live && !ringing && c.call?.state !== "hanging_up";
  const talking = mine && (c.call?.state === "in_progress" || c.call?.state === "held");
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const callButton = (label: string) => (
    <button type="button" className="crm-btn" disabled={other} title={other ? `You're on a call with ${c.lead?.name || "another lead"}` : "Call this lead"}
      onClick={() => callActions.start({ id: lead.id, name: lead.name, phone10: lead.phone10 })}
      style={{ ...btn(R.good, true), opacity: other ? 0.55 : 1, cursor: other ? "default" : "pointer" }}><Icon name="phone" size={17} />{label}</button>);

  return (
    <div role="group" aria-label="Call controls" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: R.card, border: `1px solid ${R.line}`, borderRadius: 12, padding: "8px 12px" }}>
      {c.queued?.id === lead.id ? <>
        <span role="status" style={{ fontSize: 14, fontWeight: 700, color: R.good }}>Closing the last call… calling {lead.name || "this lead"} next</span>
        <button type="button" style={btn(R.bad)} onClick={() => callActions.unqueue()}>Cancel</button>
      </> : inb && !(mine && c.live) ? <>
        <span aria-live="polite" style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 14, fontWeight: 700, minWidth: 150,
          color: inb.state === "talking" ? R.good : inb.state === "ringing" ? R.out : R.ink }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: "50%", background: inb.state === "talking" ? R.good : inb.state === "ringing" ? R.out : R.mute }} />
          {inb.state === "ringing" ? "Incoming call…" : inb.state === "talking" ? `On call · ${mmss(Math.max(0, Math.round((now - (inb.talkSince ?? now)) / 1000)))}` : inb.state === "ended" ? "Call ended" : "Missed call"}</span>
        {inb.state === "ringing" && <button type="button" style={btn(R.good, true)} onClick={() => callActions.answer()}>Answer</button>}
        {inb.state === "talking" && <>
          <button type="button" style={btn(c.muted ? R.bad : undefined)} onClick={() => callActions.mute()}>{c.muted ? "Unmute" : "Mute"}</button>
          <button type="button" style={btn(R.bad, true)} onClick={() => callActions.tell({ kind: "hangup" })}>Hang up</button>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, color: R.mute, marginLeft: "auto" }}>
            <span style={{ whiteSpace: "nowrap" }}>Lead&apos;s volume</span>
            <input type="range" min={0.25} max={4} step={0.25} value={c.volume} aria-label="Lead's volume" onChange={(e) => callActions.volume(Number(e.target.value))}
              style={{ width: 140, accentColor: R.good }} />
            <span style={{ width: 40, textAlign: "right", fontVariantNumeric: "tabular-nums", color: R.ink, fontWeight: 700 }}>{Math.round(c.volume * 100)}%</span>
          </label>
        </>}
        {(inb.state === "ended" || inb.state === "missed") && callButton(inb.state === "missed" ? "Call back" : "Call again")}
      </> : !mine || (!c.live && !c.ended) ? <>
        {callButton("Call")}
        {mine && c.error ? <span role="alert" style={{ color: R.bad, fontSize: 13, fontWeight: 600 }}>{c.error}</span>
          : other ? <span style={{ color: R.mute, fontSize: 13 }}>On a call with {c.lead?.name || "another lead"}</span> : null}
      </> : <>
        <span aria-live="polite" style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 14, fontWeight: 700, color: c.error ? R.bad : c.ended ? R.ink : R.good, minWidth: 140 }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: "50%", background: c.error ? R.bad : c.live ? R.good : R.mute }} />{c.error || c.text}</span>
        {ringing && <>
          <button type="button" style={btn(R.good, true)} onClick={() => callActions.answer()}>Answer</button>
          <button type="button" style={btn(R.bad)} disabled={c.busy} onClick={() => callActions.hangup()}>Cancel</button>
        </>}
        {connected && <>
          <button type="button" style={btn(c.muted ? R.bad : undefined)} disabled={!talking} onClick={() => callActions.mute()}>{c.muted ? "Unmute" : "Mute"}</button>
          <button type="button" style={btn()} disabled={c.busy || !talking} onClick={() => callActions.hold()}>{c.call?.state === "held" ? "Resume" : "Hold"}</button>
          <button type="button" style={btn(R.bad, true)} disabled={c.busy} onClick={() => callActions.hangup()}>Hang up</button>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, color: R.mute, marginLeft: "auto" }}>
            <span style={{ whiteSpace: "nowrap" }}>Lead&apos;s volume</span>
            <input type="range" min={0.25} max={4} step={0.25} value={c.volume} aria-label="Lead's volume" onChange={(e) => callActions.volume(Number(e.target.value))}
              style={{ width: 140, accentColor: R.good }} />
            <span style={{ width: 40, textAlign: "right", fontVariantNumeric: "tabular-nums", color: R.ink, fontWeight: 700 }}>{Math.round(c.volume * 100)}%</span>
          </label>
        </>}
        {c.ended && callButton("Call again")}
      </>}
    </div>
  );
}
