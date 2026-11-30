import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CheckCircle2, ShieldAlert, XCircle } from "lucide-react";
import { useState } from "react";
import type { RemediationAction } from "@shared/types";
import { api } from "../lib/api";
import { dateTime } from "../lib/format";
import { Empty, ErrorNote, Mono, Panel, Spinner } from "./ui";

const RISK: Record<RemediationAction["risk"], string> = { low: "text-ok border-ok/30", medium: "text-warn border-warn/30", high: "text-sev-critical border-sev-critical/40" };

export function RemediationPanel({ incidentId }: { incidentId: string }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["remediations", incidentId], queryFn: () => api.remediations(incidentId) });
  const items = data?.items ?? [];
  const latestInvestigation = items[0]?.investigationId;
  const current = items.filter((a) => a.investigationId === latestInvestigation);
  return (
    <Panel title="Remediation" actions={<span className="text-[11px] text-muted">human approval · simulated execution</span>}>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <ErrorNote error={error} retry={refetch} />
      ) : !current.length ? (
        <Empty title="No proposals yet">Run an investigation; proposals are generated from the top hypotheses.</Empty>
      ) : (
        <ul className="divide-y divide-line-soft">
          {current.map((a) => (
            <ActionRow key={a.id} action={a} incidentId={incidentId} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ActionRow({ action: a, incidentId }: { action: RemediationAction; incidentId: string }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const done = () => {
    qc.invalidateQueries({ queryKey: ["remediations", incidentId] });
    qc.invalidateQueries({ queryKey: ["incident", incidentId] });
    qc.invalidateQueries({ queryKey: ["overview"] });
  };
  const approve = useMutation({ mutationFn: () => api.approve(a.id, typed.trim()), onSuccess: () => (setConfirming(false), done()) });
  const reject = useMutation({ mutationFn: () => api.reject(a.id, "Not appropriate for this incident"), onSuccess: done });
  const execute = useMutation({ mutationFn: () => api.execute(a.id), onSuccess: done });
  const err = approve.error ?? reject.error ?? execute.error;
  return (
    <li className="px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] font-medium leading-snug">{a.title}</p>
        <span className={clsx("shrink-0 rounded border px-1.5 text-[11px] font-medium", RISK[a.risk])}>{a.risk} risk</span>
      </div>
      <p className="mt-0.5 text-[12px] text-muted">{a.description}</p>
      <pre className="mt-2 overflow-x-auto rounded-md border border-line-soft bg-ink px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed text-fg/85" aria-label="Command preview (never executed)">{a.commandPreview}</pre>
      <p className="mt-1 text-[11px] text-faint">Preview only — TraceMind does not run commands against real systems.</p>

      {a.status === "proposed" && !confirming && (
        <div className="mt-2 flex gap-2">
          <button className="btn-ghost h-7" onClick={() => setConfirming(true)}>Review and approve</button>
          <button className="btn h-7 text-muted hover:text-fg" onClick={() => reject.mutate()} disabled={reject.isPending}>Reject</button>
        </div>
      )}
      {a.status === "proposed" && confirming && (
        <form
          className="mt-2 space-y-2 rounded-md border border-warn/30 bg-warn/5 p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            approve.mutate();
          }}
        >
          <p className="flex gap-1.5 text-[12px]">
            <ShieldAlert className="mt-px h-4 w-4 shrink-0 text-warn" aria-hidden />
            To approve, type the action id <Mono className="text-fg">{a.id}</Mono>
          </p>
          <input className="input w-full font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type the action id to confirm" autoFocus />
          <div className="flex gap-2">
            <button type="submit" className={a.risk === "high" ? "btn-danger h-7" : "btn-primary h-7"} disabled={typed.trim() !== a.id || approve.isPending}>Approve action</button>
            <button type="button" className="btn h-7 text-muted hover:text-fg" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </form>
      )}
      {a.status === "approved" && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-ok">Approved by {a.approvedBy}</span>
          <button className="btn-primary h-7" onClick={() => execute.mutate()} disabled={execute.isPending}>{execute.isPending ? "Running simulation…" : "Execute in simulation"}</button>
        </div>
      )}
      {(a.status === "executed" || a.status === "rejected") && (
        <p className={clsx("mt-2 flex gap-1.5 text-[12px]", a.status === "executed" ? "text-fg/90" : "text-muted")}>
          {a.status === "executed" ? <CheckCircle2 className="mt-px h-4 w-4 shrink-0 text-ok" aria-hidden /> : <XCircle className="mt-px h-4 w-4 shrink-0 text-faint" aria-hidden />}
          <span>
            {a.result}
            {a.executedAt && <span className="block text-faint">{a.approvedBy} · {dateTime(a.executedAt)}</span>}
          </span>
        </p>
      )}
      {err && <p className="mt-1 text-[12px] text-sev-critical" role="alert">{(err as Error).message}</p>}
    </li>
  );
}
