import type { Service, ServiceDependency } from "../../shared/types";

/** Simulated demo architecture. */
export const SERVICES: Service[] = [
  { id: "api-gateway", name: "API Gateway", kind: "gateway", team: "platform", tier: 0, description: "Edge entry point; routes /v1/* to backend services.", runtime: "envoy 1.31", version: "1.31.2" },
  { id: "auth-service", name: "Authentication Service", kind: "service", team: "identity", tier: 1, description: "Session validation and token issuance. Sessions cached in Redis.", runtime: "go 1.24", version: "v3.8.0" },
  { id: "order-service", name: "Order Service", kind: "service", team: "commerce", tier: 1, description: "Cart, checkout orchestration and order history.", runtime: "node 22", version: "v5.1.9" },
  { id: "payment-service", name: "Payment Service", kind: "service", team: "payments", tier: 1, description: "Charge creation and payment-provider integration.", runtime: "node 22", version: "v2.13.4" },
  { id: "postgres-primary", name: "Database (PostgreSQL)", kind: "database", team: "data-infra", tier: 0, description: "Primary OLTP database for orders, payments and sessions (max_connections=100).", runtime: "postgres 16", version: "16.4" },
  { id: "redis-cache", name: "Redis Cache", kind: "cache", team: "data-infra", tier: 0, description: "Session and catalog cache (maxmemory 4gb).", runtime: "redis 7.2", version: "7.2.5" },
];

export const DEPENDENCIES: ServiceDependency[] = [
  { source: "api-gateway", target: "auth-service", protocol: "http" },
  { source: "api-gateway", target: "order-service", protocol: "http" },
  { source: "api-gateway", target: "payment-service", protocol: "http" },
  { source: "auth-service", target: "redis-cache", protocol: "redis" },
  { source: "auth-service", target: "postgres-primary", protocol: "sql" },
  { source: "order-service", target: "postgres-primary", protocol: "sql" },
  { source: "order-service", target: "redis-cache", protocol: "redis" },
  { source: "order-service", target: "payment-service", protocol: "http" },
  { source: "payment-service", target: "postgres-primary", protocol: "sql" },
];

/** Known capacity limits used to detect saturation (e.g. connection pools). */
export const CAPACITY: Record<string, Record<string, number>> = {
  "postgres-primary": { active_connections: 100 },
  "redis-cache": { memory_used: 100 },
};

export const METRIC_UNITS: Record<string, string> = {
  request_rate: "req/s",
  error_rate: "%",
  latency_p95: "ms",
  cpu: "%",
  active_connections: "conn",
  hit_ratio: "%",
  memory_used: "%",
};
