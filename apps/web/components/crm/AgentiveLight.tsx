"use client";

// The Agentive panel light in the sidebar, above the FTP box (client, 22 Dec 2026): red while the rep is not signed in to the
// Agentive panel (or CallFlow's Chrome extension isn't running), green "Ready to call" once they are. Click it to open the panel.
// It sits in the sidebar's fixed block, so it never scrolls with the menu.
import { R } from "@/components/report/kit";
import { callActions, useCallPart, type PanelStatus } from "@/lib/callStore";
import { AGENTIVE_ENABLED } from "./CallDock";

const LOOK: Record<PanelStatus, { tone: "ok" | "bad" | "warn" | "idle"; text: string; hint: string }> = {
  ready: { tone: "ok", text: "Agentive · Ready to call", hint: "Signed in to the Agentive panel and Available" },
  "signed-in": { tone: "warn", text: "Agentive · Set to Available", hint: "Signed in, but the panel doesn't say Ready: open it and set yourself Available" },
  "signed-out": { tone: "bad", text: "Agentive · Sign in to call", hint: "Click to open the panel and sign in" },
  "no-extension": { tone: "bad", text: "Agentive · Extension not running", hint: "Turn on CallFlow's Chrome extension (chrome://extensions) and reload" },
  "old-extension": { tone: "warn", text: "Agentive · Update the extension", hint: "Your CallFlow Chrome extension is older than 0.7.0: install the new files" },
  unknown: { tone: "idle", text: "Agentive · Checking…", hint: "Looking for the Agentive panel" },
};
const TONE = {
  ok: { bg: "#e5efe0", bd: "#bcd6b1", fg: "#3d6b2c", dot: "#3d8f3a" },
  bad: { bg: "#f8e3df", bd: "#e8c4bd", fg: "#a8332a", dot: "#d1432f" },
  warn: { bg: "#fff1d6", bd: "#e8c777", fg: "#8a5a12", dot: "#d99a1c" },
  idle: { bg: "#f1ede6", bd: "#ddd3c4", fg: "#8f8577", dot: "#b3a999" },
};

export default function AgentiveLight() {
  const panel = useCallPart((s) => s.panel);
  if (!AGENTIVE_ENABLED) return null;
  const l = LOOK[panel];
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
