import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { INCIDENT_STATUSES, SEVERITIES, type InvestigationEvent } from "../../../shared/types";
import { changeStatus } from "../core/incidents";
import { runInvestigation } from "../core/investigations";
import * as repo from "../db/repo";
import type { Env } from "../env";
import { HttpError, parseJson, parseQuery } from "../lib/http";

export const incidents = new Hono<{ Bindings: Env }>();

const ID = /^INC-\d{1,9}$/;
function incidentId(raw: string) {
  if (!ID.test(raw)) throw new HttpError(400, "Invalid incident id (expected INC-<number>)");
  return raw;
}

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  severity: z.enum(SEVERITIES as [string, ...string[]]).optional(),
  status: z.enum(["open", "investigating", "identified", "mitigated", "resolved", "active"]).optional(),
  service: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

incidents.get("/", async (c) => {
  const q = parseQuery(c, listQuery);
  return c.json(await repo.listIncidents(c.env.DB, q as repo.IncidentFilter));
});

incidents.get("/:id", async (c) => {
  const id = incidentId(c.req.param("id"));
  const inc = await repo.getIncident(c.env.DB, id);
  if (!inc) throw new HttpError(404, `Incident ${id} not found`);
  const [events, deployments] = await Promise.all([repo.listEvents(c.env.DB, id), inc.runId ? repo.queryDeployments(c.env.DB, { runId: inc.runId, limit: 50 }) : Promise.resolve([])]);
  return c.json({ incident: inc, events, deployments });
});

const statusBody = z.object({
  status: z.enum(INCIDENT_STATUSES as [string, ...string[]]),
  actor: z.string().trim().min(1).max(64).default("operator"),
  note: z.string().trim().max(500).optional(),
});

incidents.patch("/:id/status", async (c) => {
  const id = incidentId(c.req.param("id"));
  const body = await parseJson(c, statusBody);
  const inc = await changeStatus(c.env.DB, id, body.status as never, body.actor, body.note);
  return c.json({ incident: inc });
});

const noteBody = z.object({ message: z.string().trim().min(1).max(1000), actor: z.string().trim().min(1).max(64).default("operator") });

incidents.post("/:id/notes", async (c) => {
  const id = incidentId(c.req.param("id"));
  const body = await parseJson(c, noteBody);
  if (!(await repo.getIncident(c.env.DB, id))) throw new HttpError(404, `Incident ${id} not found`);
  await repo.eventStmt(c.env.DB, { incidentId: id, ts: Date.now(), type: "note", message: body.message, actor: body.actor }).run();
  return c.json({ events: await repo.listEvents(c.env.DB, id) }, 201);
});

const telemetryQuery = z.object({ type: z.enum(["logs", "metrics", "traces", "deployments"]) });

incidents.get("/:id/telemetry", async (c) => {
  const id = incidentId(c.req.param("id"));
  const { type } = parseQuery(c, telemetryQuery);
  const inc = await repo.getIncident(c.env.DB, id);
  if (!inc) throw new HttpError(404, `Incident ${id} not found`);
  if (!inc.runId) return c.json({ items: [] });
  const db = c.env.DB;
  switch (type) {
    case "logs":
      return c.json(await repo.queryLogs(db, { runId: inc.runId, limit: 500 }));
    case "metrics":
      return c.json({ items: await repo.querySeries(db, { runId: inc.runId }) });
    case "traces":
      return c.json({ items: await repo.listTraceSummaries(db, { runId: inc.runId, limit: 100 }) });
    case "deployments":
      return c.json({ items: await repo.queryDeployments(db, { runId: inc.runId, limit: 50 }) });
  }
});

incidents.get("/:id/investigations", async (c) => {
  const id = incidentId(c.req.param("id"));
  return c.json(await repo.listInvestigations(c.env.DB, { incidentId: id, limit: 50, offset: 0 }));
});

incidents.get("/:id/remediations", async (c) => {
  const id = incidentId(c.req.param("id"));
  return c.json({ items: await repo.listRemediations(c.env.DB, id) });
});

/**
 * Starts an investigation. Default response is a Server-Sent Events stream of real engine events
 * (step started/completed, findings, hypotheses, final report). Use ?stream=false for a single JSON report.
 */
incidents.post("/:id/investigations", async (c) => {
  const id = incidentId(c.req.param("id"));
  const inc = await repo.getIncident(c.env.DB, id);
  if (!inc) throw new HttpError(404, `Incident ${id} not found`);
  const running = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM investigations WHERE incident_id = ? AND status = 'running' AND started_at > ?").bind(id, Date.now() - 2 * 60_000).first<{ n: number }>();
  if ((running?.n ?? 0) > 0) throw new HttpError(409, "An investigation for this incident is already running");

  if (c.req.query("stream") === "false") {
    const report = await runInvestigation(c.env, id, { actor: "operator" });
    return c.json({ report }, 201);
  }
  return streamSSE(c, async (stream) => {
    let open = true;
    stream.onAbort(() => {
      open = false;
    });
    const send = async (e: InvestigationEvent) => {
      if (!open) return;
      try {
        await stream.writeSSE({ event: e.type, data: JSON.stringify(e) });
      } catch {
        open = false; // client went away; the investigation still completes and is persisted
      }
    };
    try {
      await runInvestigation(c.env, id, { actor: "operator", onEvent: send });
    } catch (err) {
      await send({ type: "error", message: err instanceof Error ? err.message : String(err) });
    }
  });
});
