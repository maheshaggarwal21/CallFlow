"use client";

// The progressive dialer (client, 22 Dec 2026): on the Leads page a rep starts a session and CallFlow serves the next lead,
// in the Leads page's order, skipping any lead another rep is on. "Next lead" places the call at once (a deliberate click).
// With "Auto-advance" on (Codes tab), the end of a call (hung up or finished) starts a countdown "Calling <lead> in 10s:
// Call now / Skip / Pause". Pause stops the dialer so the rep can fill the form; saving the outcome then carries on.
// "Pause after each call" holds the dialer at every call end until the outcome is saved. Nothing is called without the
// visible countdown, and a ring the rep never answered does not advance.
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";
import { R } from "@/components/report/kit";
import { groupPhone } from "@/lib/crm";
import { AGENTIVE_ENABLED, callLead } from "./CallDock";
import { callActions } from "@/lib/callStore";
import { Btn } from "./kit";

type Lead = { id: string; name: string | null; phone10: string };
type Status = { settings: { enabled: boolean; auto_advance: boolean; countdown_sec: number; max_per_day: number | null }; used: { hour: number; day: number }; blocked: string | null };
const LIGHT = "#f3e7d6", DIM = "#d9c7ae";
const savedWait = () => { try { return localStorage.getItem("cf-dialer-wait") === "1"; } catch { return false; } };

export default function DialerBar() {
  const { data: st, mutate } = useSWR<Status>(AGENTIVE_ENABLED ? "/crm/calls/dialer/status" : null, fetcher, { refreshInterval: 60_000 });
  const [running, setRunning] = useState(false);
  const [held, setHeld] = useState(false);               // paused so the rep can fill the form
  const [wait, setWait] = useState(false);               // "Pause after each call"
  const [lead, setLead] = useState<Lead | null>(null);   // the lead being counted down to
  const [left, setLeft] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(0);
  const skipped = useRef<string[]>([]);
  const needNext = useRef(false);                        // a call was placed and the dialer has not yet moved on from it
  const live = useRef({ running, st, lead, wait, held });
  live.current = { running, st, lead, wait, held };
  useEffect(() => setWait(savedWait()), []);
  const toggleWait = (v: boolean) => { setWait(v); try { localStorage.setItem("cf-dialer-wait", v ? "1" : "0"); } catch { /* private window */ } };

  const next = useCallback(async (): Promise<Lead | null> => {
    setBusy(true); setMsg("");
    try {
      const r = await api.post<{ lead: Lead | null }>("/crm/calls/dialer/next", { skip: skipped.current });
      skipped.current = [];
      if (!r.lead) { setRunning(false); setMsg("No more leads to call right now."); }
      return r.lead;
    } catch (e) { setRunning(false); setMsg((e as Error).message); return null; } finally { setBusy(false); mutate(); }
  }, [mutate]);

  const go = useCallback((l: Lead) => { setLead(null); setLeft(null); setHeld(false); setPlaced((n) => n + 1); needNext.current = true; callLead(l); }, []);
  const release = (l: Lead | null) => { if (l) api.delete(`/crm/leads/${l.id}/lock`).catch(() => {}); };

  // move on from the last call: fetch the next lead and count down to it
  const advance = useCallback(async () => {
    const { running: r, st: s, lead: pending } = live.current;
    if (!r || !s?.settings.auto_advance || pending || !needNext.current) return;
    needNext.current = false;
    const l = await next();
    if (l) { setHeld(false); setLead(l); setLeft(s.settings.countdown_sec); } else needNext.current = true;
  }, [next]);

  const press = async () => { setRunning(true); setHeld(false); const l = await next(); if (l) go(l); };   // Start / Next lead: a deliberate click
  const stop = () => { callActions.unqueue(); release(live.current.lead); setRunning(false); setHeld(false); setLead(null); setLeft(null); needNext.current = false; };
  const hold = () => { release(live.current.lead); setLead(null); setLeft(null); setHeld(true); needNext.current = true; };   // fill the form first
  const skip = async () => {
    const l = live.current.lead; if (!l) return;
    skipped.current = [l.id]; setLeft(null);
    const n = await next(); if (n) { setLead(n); setLeft(live.current.st?.settings.countdown_sec ?? 10); } else setLead(null);
  };

  // a call ended: count down to the next lead, or wait for the form when the rep asked to
  useEffect(() => {
    const on = () => { if (live.current.wait) { if (live.current.running && needNext.current) setHeld(true); } else advance(); };
    window.addEventListener("cf-call-ended", on);
    return () => window.removeEventListener("cf-call-ended", on);
  }, [advance]);
  // the outcome was saved: carry on if the dialer was held (or the call end never reached it)
  useEffect(() => {
    const on = () => advance();
    window.addEventListener("cf-outcome-saved", on);
    return () => window.removeEventListener("cf-outcome-saved", on);
  }, [advance]);

  useEffect(() => {
    if (left === null || !lead) return;
    if (left <= 0) { go(lead); return; }
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left, lead, go]);

  if (!st?.settings.enabled) return null;
  const s = st.settings;
  return (
    // sits in the pinned Leads band (dark), so it is always on screen; light text for the dark background
    <span role="region" aria-label="Dialer" style={{ display: "inline-flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: LIGHT }}>
      {lead && left !== null ? <>
        <span aria-live="polite">Calling <b>{lead.name || "a lead"}</b> <span style={{ color: DIM }}>{groupPhone(lead.phone10)}</span> in <b>{left}s</b></span>
        <Btn kind="good" onClick={() => go(lead)}>Call now</Btn>
        <Btn kind="ghost" onClick={skip} disabled={busy}>Skip</Btn>
        <Btn kind="ghost" onClick={hold} title="Stop the dialer so you can fill the form; saving it carries on">Pause (fill the form)</Btn>
        <Btn kind="danger" onClick={stop}>Stop</Btn>
      </> : running && held ? <>
        <span role="status">Paused: fill the form. The next lead follows when you save it.</span>
        <Btn kind="good" onClick={advance} disabled={busy}>Resume now</Btn>
        <Btn kind="danger" onClick={stop}>Stop</Btn>
      </> : running ? <>
        <span style={{ color: DIM }}>{s.auto_advance ? "When this call ends, the next lead is called after a countdown." : "Save the outcome, then press Next lead."}</span>
        {!s.auto_advance && <Btn onClick={press} disabled={busy}>Next lead</Btn>}
        <Btn kind="danger" onClick={stop}>Stop</Btn>
      </> : <>
        <Btn onClick={press} disabled={busy || !!st.blocked} title={st.blocked ?? "Calls the next lead for you"}>Start calling session</Btn>
        {st.blocked && <span style={{ color: DIM }}>{st.blocked}</span>}
      </>}
      {msg && <span role="alert" style={{ color: "#ffb4a8", fontWeight: 600 }}>{msg}</span>}
      {s.auto_advance && <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, color: DIM }}>
        <input type="checkbox" checked={wait} onChange={(e) => toggleWait(e.target.checked)} />Pause after each call</label>}
      <span style={{ color: DIM, fontSize: 12, fontVariantNumeric: "tabular-nums" }}>Session {placed} · today {st.used.day}{s.max_per_day !== null && ` of ${s.max_per_day}`}</span>
    </span>
  );
}
