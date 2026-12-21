import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { requirePermission } from "../middleware/requirePermission";

// Regression guard for the seat-router gating (security review, 22 Dec 2026).
// The seat routes are mounted at the SAME base as the Leads-gated calls router, seat-router first. The Users-tab
// gate must apply ONLY to /seats/* — a path-less use() on the first router 403s non-seat requests (every rep's
// call routes) before they can fall through. This proves per-route gating lets them through.
function buildApp(gate: "per-route" | "path-less (BUG)") {
  const app = express();
  // stub auth: the test sets req.user from headers, like requireAuth would from the JWT/DB
  app.use((req, _res, next) => { req.user = { sub: "u", name: "u", role: req.get("x-role") as any, color_index: 0, permissions: (req.get("x-perms") ?? "").split(",").filter(Boolean) }; next(); });

  const seats = express.Router();
  if (gate === "path-less (BUG)") seats.use(requirePermission("users"));
  const g = gate === "per-route" ? [requirePermission("users")] : [];
  seats.get("/seats/:id", ...g, (_req, res) => res.json({ ok: "seats" }));

  const calls = express.Router();
  calls.use(requirePermission("crm_leads"));
  calls.get("/ready", (_req, res) => res.json({ ok: "ready" }));

  app.use("/calls", seats);  // first, like index.ts
  app.use("/calls", calls);  // second
  return app;
}

function req(app: express.Express, path: string, role: string, perms: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as AddressInfo).port;
      fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-role": role, "x-perms": perms } })
        .then((r) => { server.close(); resolve(r.status); }).catch((e) => { server.close(); reject(e); });
    });
  });
}

test("per-route gate: a Leads-only rep can reach /ready but not /seats", async () => {
  const app = buildApp("per-route");
  assert.equal(await req(app, "/calls/ready", "employee", "crm_leads"), 200);     // calling works
  assert.equal(await req(app, "/calls/seats/x", "employee", "crm_leads"), 403);   // seats blocked
  assert.equal(await req(app, "/calls/seats/x", "admin", "users"), 200);          // Users tab allowed
  assert.equal(await req(app, "/calls/ready", "owner", ""), 200);                 // owner always
  assert.equal(await req(app, "/calls/seats/x", "owner", ""), 200);
});

test("path-less gate would wrongly block a Leads-only rep's call routes (documents the bug we fixed)", async () => {
  const app = buildApp("path-less (BUG)");
  assert.equal(await req(app, "/calls/ready", "employee", "crm_leads"), 403); // the regression: calling broken
});
