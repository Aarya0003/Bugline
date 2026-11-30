import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, RouterProvider } from "react-router";
import { Layout } from "./components/Layout";
import { api } from "./lib/api";
import { HistoryPage } from "./pages/History";
import { IncidentDetailPage } from "./pages/IncidentDetail";
import { IncidentsPage } from "./pages/Incidents";
import { OverviewPage } from "./pages/Overview";
import { ServicesPage } from "./pages/Services";
import { SettingsPage } from "./pages/Settings";
import { TelemetryPage } from "./pages/Telemetry";
import "./styles.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: false } } });

function NotFound() {
  return (
    <div className="py-16 text-center">
      <p className="text-[15px] font-medium">This page does not exist.</p>
      <Link to="/" className="mt-2 inline-block text-accent hover:underline">Go to the overview</Link>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <OverviewPage /> },
      { path: "/incidents", element: <IncidentsPage /> },
      { path: "/incidents/:id", element: <IncidentDetailPage /> },
      { path: "/services", element: <ServicesPage /> },
      { path: "/history", element: <HistoryPage /> },
      { path: "/telemetry", element: <TelemetryPage /> },
      { path: "/settings", element: <SettingsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

/** Seeds demo data on first visit (incrementally, a couple of scenario replays per request). */
function BootstrapGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ done: boolean; claimed: number; total: number; error?: string }>({ done: false, claimed: 0, total: 0 });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 40 && !cancelled; attempt++) {
        try {
          const r = await api.bootstrap();
          if (cancelled) return;
          setState({ done: r.done, claimed: r.claimed, total: r.total });
          if (r.done) return;
          if (r.processed === 0) await new Promise((res) => setTimeout(res, 600));
        } catch (err) {
          if (!cancelled) setState((s) => ({ ...s, error: (err as Error).message }));
          return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  if (state.done) return <>{children}</>;
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="panel w-full max-w-sm p-5" role="status" aria-live="polite">
        <p className="flex items-center gap-2 font-medium">
          {!state.error && <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />}
          {state.error ? "Could not prepare demo data" : "Preparing simulated demo data"}
        </p>
        <p className="mt-1.5 text-[13px] text-muted">
          {state.error ?? "Replaying the incident scenarios, running the monitors and the first investigations. This happens once per deployment."}
        </p>
        {state.total > 0 && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raised">
            <div className="h-full bg-accent transition-all" style={{ width: `${(state.claimed / state.total) * 100}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BootstrapGate>
        <RouterProvider router={router} />
      </BootstrapGate>
    </QueryClientProvider>
  </StrictMode>,
);
