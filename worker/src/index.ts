import { Hono } from "hono";
import type { Env } from "./env";
import { HttpError } from "./lib/http";
import { openapi } from "./openapi";
import { incidents } from "./routes/incidents";
import { misc } from "./routes/misc";

export const app = new Hono<{ Bindings: Env }>();

// Baseline security headers for API responses (static assets are served by Workers Assets).
app.use("/api/*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Cache-Control", "no-store");
});

// Reject cross-site state-changing requests (simple CSRF guard; the API has no cookies, this is defence in depth).
app.use("/api/*", async (c, next) => {
  const method = c.req.method;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const origin = c.req.header("origin");
    if (origin) {
      const self = new URL(c.req.url).origin;
      const allowed = origin === self || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (!allowed) return c.json({ error: "Cross-origin request rejected" }, 403);
    }
  }
  await next();
});

app.get("/api/openapi.json", (c) => c.json(openapi));
app.route("/api/incidents", incidents);
app.route("/api", misc);

app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: `No route for ${c.req.method} ${c.req.path}` }, 404) : c.text("Not found", 404)));

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, details: err.details }, err.status as 400);
  console.error("Unhandled error", err);
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") && env.ASSETS) return env.ASSETS.fetch(request);
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
