import express, { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/requirePermission";
import { CrmError } from "../services/crm.service";
import { assertCanManageSeat, control, dialerStatus, getCall, inboundLead, nextLead, handleWebhook, linkSeat, ready, seatsFor, startCall, verifySignature } from "../services/agentive.service";

// Mounted at /api/v1/crm/calls (rep routes) and /api/v1/agentive (Agentive's webhook) only when AGENTIVE_ENABLED=true.
export const callsRouter = Router();
callsRouter.use(requireAuth, requirePermission("crm_leads"));
const user = (req: Request) => req.user! as { sub: string; role: "owner" | "admin" | "employee"; name: string };
const uuid = z.string().uuid();

// one start per rep every 3 s, on top of the global limiter (a double click must not ring twice)
const lastStart = new Map<string, number>();

callsRouter.get("/ready", async (req, res) => res.json(await ready(user(req).sub, req.query.fresh === "1")));

callsRouter.get("/dialer/status", async (req, res) => res.json(await dialerStatus(user(req).sub)));
callsRouter.post("/dialer/next", async (req, res) => {
  const p = z.object({ skip: z.array(uuid).max(200).default([]) }).safeParse(req.body ?? {});
  if (!p.success) throw new CrmError(400, "skip must be a list of lead ids");
  return res.json(await nextLead(user(req), p.data.skip));
});

callsRouter.post("/inbound", async (req, res) => {
  const p = z.object({ phone: z.string().trim().min(8).max(20), create: z.boolean().optional() }).safeParse(req.body);
  if (!p.success) throw new CrmError(400, "phone is required");
  return res.json(await inboundLead(p.data.phone, !!p.data.create));
});

callsRouter.post("/", async (req, res) => {
  const p = z.object({ lead_id: uuid }).safeParse(req.body);
  if (!p.success) throw new CrmError(400, "lead_id is required");
  const me = user(req);
  if (Date.now() - (lastStart.get(me.sub) ?? 0) < 3_000) throw new CrmError(429, "One moment, the call is starting.");
  lastStart.set(me.sub, Date.now());
  return res.status(201).json(await startCall(p.data.lead_id, me));
});

callsRouter.get("/:id", async (req, res) => {
  if (!uuid.safeParse(req.params.id).success) throw new CrmError(404, "Call not found");
  return res.json(await getCall(req.params.id, user(req)));
});

callsRouter.post("/:id/:action(hangup|hold|unhold)", async (req, res) => {
  if (!uuid.safeParse(req.params.id).success) throw new CrmError(404, "Call not found");
  return res.json(await control(req.params.id, user(req), req.params.action as "hangup" | "hold" | "unhold"));
});

// Agentive seat ↔ CallFlow user: this is user administration (the Users form), so it is gated by the Users tab,
// NOT the Leads tab. assertCanManageSeat then limits an Admin to ranks below them. Mounted at the same base as
// callsRouter but registered first, so /seats/* never reaches the Leads-gated router.
export const seatsRouter = Router();
// Gate PER ROUTE, not with a path-less use(): this router is mounted at the same base as the Leads-gated calls
// router, so a non-seat request (/ready, start a call, …) must pass THROUGH without hitting the Users-tab gate.
const usersGate = [requireAuth, requirePermission("users")] as const;
seatsRouter.get("/seats/:employeeId", ...usersGate, async (req, res) => {
  if (!uuid.safeParse(req.params.employeeId).success) throw new CrmError(404, "User not found");
  await assertCanManageSeat(user(req), req.params.employeeId);
  return res.json(await seatsFor(req.params.employeeId, user(req).role));
});
seatsRouter.put("/seats/:employeeId", ...usersGate, async (req, res) => {
  const p = z.object({ member_id: z.number().int().positive().nullable() }).safeParse(req.body);
  if (!uuid.safeParse(req.params.employeeId).success || !p.success) throw new CrmError(400, "member_id must be a seat number or null");
  await assertCanManageSeat(user(req), req.params.employeeId);
  return res.json(await linkSeat(user(req), req.params.employeeId, p.data.member_id));
});
seatsRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof CrmError) return res.status(err.status).json({ error: err.message, message: err.message, ...err.extra });
  return next(err);
});

callsRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof CrmError) return res.status(err.status).json({ error: err.message, message: err.message, ...err.extra });
  return next(err);
});

// Agentive's webhook: the signature covers the exact bytes, so this router reads the raw body (mounted before express.json).
export const webhookRouter = Router();
webhookRouter.post("/webhook", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(req.get("X-Agentive-Signature-V2"), raw, process.env.AGENTIVE_WEBHOOK_SECRET ?? "")) return res.status(401).end();
  let evt: unknown;
  try { evt = JSON.parse(raw.toString("utf8")); } catch { return res.status(400).end(); }
  res.status(200).end(); // answer at once (Agentive waits 6 s), then do the work
  handleWebhook(evt).catch((e) => console.error(`[agentive] webhook failed: ${(e as Error).message}`));
});
