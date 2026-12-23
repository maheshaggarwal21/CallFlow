"use client";

// The Agentive panel light in the sidebar, above the FTP box (client, 22 Dec 2026): red while the rep is not signed in to the
// Agentive panel (or CallFlow's Chrome extension isn't running), green "Ready to call" once they are. Click it to open the panel.
// It sits in the sidebar's fixed block, so it never scrolls with the menu.
import { useCallback, useEffect } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import { callActions, useCallPart } from "@/lib/callStore";
import { AGENTIVE_ENABLED } from "./CallDock";

type Look = { tone: "ok" | "bad" | "warn" | "idle"; text: string; hint: string };
type Ready = { linked: boolean; ringable: boolean; reason: string | null; code: string | null };

/** Red/amber/green from Agentive itself (the rep's seat: can it be rung right now?) plus whether CallFlow's extension answers. */
function look(panel: string, r: Ready | undefined): Look {
  if (panel === "no-extension") return { tone: "bad", text: "Agentive · Extension not running", hint: "Turn on CallFlow's Chrome extension (chrome://extensions) and reload" };
  if (!r) return { tone: "idle", text: "Agentive · Checking…", hint: "Looking at your Agentive seat" };
  if (r.code === "feature_disabled") return { tone: "bad", text: "Agentive · Calling is off", hint: r.reason ?? "Agentive has switched off calling for the account" };
  if (!r.linked) return { tone: "bad", text: "Agentive · Not linked to you", hint: r.reason ?? "Ask the owner to link your Agentive seat" };
  if (r.ringable) return { tone: "ok", text: "Agentive · Ready to call", hint: "Signed in to the Agentive panel and Available" };
  const bad = r.code === "no_device" || r.code === "cannot_call";
  const text = r.code === "no_device" ? "Agentive · Sign in to call" : r.code === "on_call" ? "Agentive · On a call" : r.code === "cooldown" ? "Agentive · Paused (missed rings)"
    : r.code === "cannot_call" ? "Agentive · Seat can't call" : "Agentive · Set to Available";
  return { tone: bad ? "bad" : "warn", text, hint: r.reason ?? "Open the panel and set yourself Available" };
}
const TONE = {
  ok: { bg: "#e5efe0", bd: "#bcd6b1", fg: "#3d6b2c", dot: "#3d8f3a" },
  bad: { bg: "#f8e3df", bd: "#e8c4bd", fg: "#a8332a", dot: "#d1432f" },
  warn: { bg: "#fff1d6", bd: "#e8c777", fg: "#8a5a12", dot: "#d99a1c" },
  idle: { bg: "#f1ede6", bd: "#ddd3c4", fg: "#8f8577", dot: "#b3a999" },
};

export default function AgentiveLight() {
  const panel = useCallPart((s) => s.panel);
  const { data, mutate } = useSWR<Ready>(AGENTIVE_ENABLED ? "/crm/calls/ready" : null, fetcher, { refreshInterval: 15_000 });
  // right after a call ends the seat must not stay "On a call" for a minute: ask Agentive afresh, now and 4 s later, and every 5 s while it says on a call
  const fresh = useCallback(async () => { try { await mutate(await fetcher("/crm/calls/ready?fresh=1"), { revalidate: false }); } catch { /* next beat */ } }, [mutate]);
  useEffect(() => {
    const on = () => { fresh(); setTimeout(fresh, 4000); };
    window.addEventListener("cf-agentive-refresh", on);
    return () => window.removeEventListener("cf-agentive-refresh", on);
  }, [fresh]);
  useEffect(() => {
    if (data?.code !== "on_call") return;
    const t = setInterval(fresh, 5000);
    return () => clearInterval(t);
  }, [data?.code, fresh]);
  if (!AGENTIVE_ENABLED) return null;
  const l = look(panel, data);
  const t = TONE[l.tone];
  return (
    <button type="button" onClick={() => callActions.togglePanel()} title={l.hint} aria-label={`${l.text}. ${l.hint}`}
      style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", borderRadius: 10, background: t.bg, border: `1px solid ${t.bd}`,
        cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: "50%", background: t.dot, flexShrink: 0 }} />
      <span style={{ fontSize: 13, color: t.fg, fontWeight: 700, lineHeight: 1.25 }}>{l.text}</span>
    </button>
  );
}
