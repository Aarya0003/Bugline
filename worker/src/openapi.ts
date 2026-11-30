import { APP_VERSION } from "./env";

const json = (description: string) => ({ description, content: { "application/json": {} } });
const idParam = (name: string, description: string) => ({ name, in: "path", required: true, schema: { type: "string" }, description });
const q = (name: string, description: string, schema: Record<string, unknown> = { type: "string" }) => ({ name, in: "query", required: false, schema, description });

/** Hand-maintained OpenAPI 3.1 description of the TraceMind API (served at /api/openapi.json). */
export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "TraceMind API",
    version: APP_VERSION,
    description:
      "AI-assisted incident investigation API. All telemetry is SIMULATED demo data. There is no end-user authentication in demo mode; only /api/admin/* is protected (Bearer ADMIN_TOKEN). Remediation execution is always simulated.",
  },
  servers: [{ url: "/" }],
  paths: {
    "/api/health": { get: { summary: "Service health, AI and database status", responses: { 200: json("Health"), 503: json("Database unavailable") } } },
    "/api/bootstrap": { post: { summary: "Seed demo data incrementally (idempotent; call until done=true)", responses: { 200: json("Seed progress") } } },
    "/api/overview": { get: { summary: "Dashboard KPIs, severity distribution, activity and service health", responses: { 200: json("Overview") } } },
    "/api/incidents": {
      get: {
        summary: "List/search incidents",
        parameters: [q("q", "Free-text search"), q("severity", "critical|high|medium|low"), q("status", "open|investigating|identified|mitigated|resolved|active"), q("service", "Affected service id"), q("limit", "1-100", { type: "integer" }), q("offset", "Offset", { type: "integer" })],
        responses: { 200: json("Paginated incidents"), 400: json("Invalid query") },
      },
    },
    "/api/incidents/{id}": { get: { summary: "Incident detail with timeline and related deployments", parameters: [idParam("id", "INC-<number>")], responses: { 200: json("Incident"), 404: json("Not found") } } },
    "/api/incidents/{id}/status": {
      patch: {
        summary: "Change incident status (validated transitions)",
        parameters: [idParam("id", "INC-<number>")],
        requestBody: { content: { "application/json": { schema: { type: "object", required: ["status"], properties: { status: { type: "string" }, actor: { type: "string" }, note: { type: "string" } } } } } },
        responses: { 200: json("Updated incident"), 400: json("Invalid body"), 409: json("Invalid transition") },
      },
    },
    "/api/incidents/{id}/notes": { post: { summary: "Add a timeline note", parameters: [idParam("id", "INC-<number>")], responses: { 201: json("Events") } } },
    "/api/incidents/{id}/telemetry": { get: { summary: "Telemetry for the incident's stream", parameters: [idParam("id", "INC-<number>"), q("type", "logs|metrics|traces|deployments")], responses: { 200: json("Telemetry") } } },
    "/api/incidents/{id}/investigations": {
      get: { summary: "Investigations for an incident", parameters: [idParam("id", "INC-<number>")], responses: { 200: json("Investigations") } },
      post: {
        summary: "Run an investigation. Streams Server-Sent Events (started, step, finding, hypotheses, report) unless ?stream=false",
        parameters: [idParam("id", "INC-<number>"), q("stream", "false for a JSON response")],
        responses: { 200: { description: "text/event-stream" }, 201: json("Report (stream=false)"), 409: json("Already running") },
      },
    },
    "/api/incidents/{id}/remediations": { get: { summary: "Remediation actions for an incident", parameters: [idParam("id", "INC-<number>")], responses: { 200: json("Actions") } } },
    "/api/remediations/{id}/approve": { post: { summary: "Approve a proposed action (body: approver, confirm = action id)", parameters: [idParam("id", "Action id")], responses: { 200: json("Action"), 400: json("Bad confirmation"), 409: json("Wrong state") } } },
    "/api/remediations/{id}/reject": { post: { summary: "Reject an action (body: actor, reason?)", parameters: [idParam("id", "Action id")], responses: { 200: json("Action") } } },
    "/api/remediations/{id}/execute": { post: { summary: "Execute an APPROVED action in simulation only (body: actor)", parameters: [idParam("id", "Action id")], responses: { 200: json("Result"), 409: json("Not approved") } } },
    "/api/investigations": { get: { summary: "Investigation history", parameters: [q("q", "Search"), q("engine", "ai-assisted|rule-based"), q("matched", "true|false (ground-truth match)")], responses: { 200: json("Paginated investigations") } } },
    "/api/investigations/{id}": { get: { summary: "Full investigation report", parameters: [idParam("id", "inv_…")], responses: { 200: json("Report"), 404: json("Not found") } } },
    "/api/services": { get: { summary: "Services with health and dependency edges", responses: { 200: json("Services") } } },
    "/api/telemetry/streams": { get: { summary: "Telemetry streams (one per simulated replay)", responses: { 200: json("Streams") } } },
    "/api/telemetry/logs": { get: { summary: "Search logs", parameters: [q("run", "Stream id"), q("service", "Service"), q("level", "debug|info|warn|error"), q("q", "Text search"), q("from", "ms epoch"), q("to", "ms epoch")], responses: { 200: json("Logs") } } },
    "/api/telemetry/metrics": { get: { summary: "Metric series for a stream", parameters: [q("run", "Stream id (required)"), q("service", "Service"), q("metric", "Metric")], responses: { 200: json("Series") } } },
    "/api/telemetry/traces": { get: { summary: "Trace summaries", parameters: [q("run", "Stream id"), q("service", "Service"), q("status", "ok|error")], responses: { 200: json("Traces") } } },
    "/api/telemetry/traces/{traceId}": { get: { summary: "All spans of a trace", parameters: [idParam("traceId", "hex trace id")], responses: { 200: json("Spans") } } },
    "/api/telemetry/deployments": { get: { summary: "Deployments and config changes", parameters: [q("run", "Stream id"), q("service", "Service")], responses: { 200: json("Deployments") } } },
    "/api/scenarios": { get: { summary: "Available incident scenarios", responses: { 200: json("Scenarios") } } },
    "/api/scenarios/{key}/trigger": { post: { summary: "Replay a scenario: generate telemetry, run monitors, open an incident (rate limited)", parameters: [idParam("key", "db-latency-spike|bad-deploy|cache-failure")], responses: { 201: json("Incident"), 429: json("Rate limited") } } },
    "/api/admin/reset": { post: { summary: "Delete all data (Bearer ADMIN_TOKEN). Disabled when the secret is unset.", responses: { 200: json("OK"), 401: json("Bad token"), 403: json("Disabled") } } },
  },
};
