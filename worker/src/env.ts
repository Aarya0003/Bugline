export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  AI?: Ai;
  APP_ENV?: string;
  AI_MODEL?: string;
  AI_ENABLED?: string;
  /** Secret (wrangler secret put ADMIN_TOKEN). When unset, destructive admin endpoints are disabled. */
  ADMIN_TOKEN?: string;
}

export const APP_VERSION = "1.0.0";
