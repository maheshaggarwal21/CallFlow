"use client";

// Users form (Super Admin): which Agentive seat this person calls from (client, 22 Dec 2026). Saves on pick.
// A seat is matched by email on its own; pick one here when the emails differ. A seat can be shared by two CallFlow users, but Agentive allows only one call at a time on it; Agentive's Terms say one login per person.
import { useState, type CSSProperties } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";

type Seat = { id: number; name: string; email: string; taken_by: string | null; locked: boolean };
type Seats = { seats: Seat[]; current: { member_id: number; how: "saved" | "email" } | null; suggested: number | null };

export default function AgentiveSeat({ employeeId, input, hint }: { employeeId: string; input: CSSProperties; hint: CSSProperties }) {
  const { data, error, mutate } = useSWR<Seats>(`/crm/calls/seats/${employeeId}`, fetcher);
  const [msg, setMsg] = useState("");
  const save = async (memberId: number | null) => {
    setMsg("Saving…");
    try { await mutate(await api.put<Seats>(`/crm/calls/seats/${employeeId}`, { member_id: memberId }), false); setMsg("Saved"); }
    catch (e) { setMsg((e as Error).message); }
  };
  if (error) return <span style={hint}>Agentive isn&apos;t reachable right now.</span>;
  if (!data) return <span style={hint}>Loading Agentive seats…</span>;
  const cur = data.current?.member_id ?? "";
  const suggested = data.seats.find((s) => s.id === data.suggested);
  return (
    <>
      <select value={cur} onChange={(e) => save(e.target.value ? Number(e.target.value) : null)} style={input}>
        <option value="">— Not linked (can&apos;t call) —</option>
        {data.seats.map((s) => (
          <option key={s.id} value={s.id} disabled={s.locked}>{s.name} · {s.email}{s.taken_by ? ` (also ${s.taken_by}'s)` : ""}</option>
        ))}
      </select>
      <span style={{ ...hint, display: "block", marginTop: 6, fontSize: 12.5 }}>
        {suggested ? <>Same name in Agentive: <button type="button" onClick={() => save(suggested.id)}
            style={{ border: "none", background: "none", padding: 0, color: "#e8641b", fontWeight: 700, cursor: "pointer", fontSize: 12.5 }}>link {suggested.name}</button></>
          : data.current?.how === "email" ? "Linked by the same email."
          : data.current ? "Linked." : "Pick their Agentive login to let them call from CallFlow."}
        {msg && <> · {msg}</>}
      </span>
    </>
  );
}
