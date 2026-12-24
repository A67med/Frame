import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  cancelScan,
  prepareFolders,
  useScanState,
  type ActiveScan,
} from "@/features/library/local-library/scan-service";
import { useT } from "@/lib/i18n";
import { useModalBack } from "@/lib/use-modal-back";
import { ActivityPane } from "./activity-pane";
import { DuplicatesPane } from "./duplicates-pane";
import { FoldersPane } from "./folders-pane";
import { MissingPane, useMissingEntries } from "./missing-pane";
import { baseName, TextButton } from "./parts";

export type ScanCenterTab = "folders" | "activity" | "missing" | "duplicates";

export function useProgressText(): (active: ActiveScan) => string {
  const t = useT();
  return ({ phase, done, total, found }) => {
    if (phase === "reading") return t("Reading folders. {n} files found so far.", { n: found });
    const values = { done, total: total ?? found };
    return phase === "fingerprinting"
      ? t("Checking files: {done} of {total}", values)
      : t("Finding titles: {done} of {total}", values);
  };
}

function Progress({ active, waiting }: { active: ActiveScan; waiting: number }) {
  const t = useT();
  const describe = useProgressText();
  const ratio = active.total ? active.done / active.total : null;
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-canvas/50 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="truncate text-[13px] font-semibold text-ink">
          {t("Scanning {folder}", { folder: baseName(active.folder) })}
          {waiting > 0 && (
            <span className="ms-2 text-[12px] font-normal text-ink-muted">
              {t("{n} more waiting", { n: waiting })}
            </span>
          )}
        </span>
        <div
          role="progressbar"
          aria-label={t("Scan progress")}
          aria-valuemin={0}
          aria-valuemax={active.total ?? undefined}
          aria-valuenow={active.total ? active.done : undefined}
          className="h-1 overflow-hidden rounded-full bg-raised"
        >
          <div
            className={`h-full rounded-full bg-accent transition-[width] duration-200 ${ratio == null ? "w-1/4 animate-pulse" : ""}`}
            style={ratio == null ? undefined : { width: `${Math.round(ratio * 100)}%` }}
          />
        </div>
        <span className="text-[12px] tabular-nums text-ink-muted">{describe(active)}</span>
      </div>
      <TextButton onClick={cancelScan}>{t("Stop")}</TextButton>
    </div>
  );
}

export function ScanCenter({
  initialTab,
  onClose,
}: {
  initialTab: ScanCenterTab;
  onClose: () => void;
}) {
  const t = useT();
  const { active, queue } = useScanState();
  const missing = useMissingEntries().length;
  const [tab, setTab] = useState(initialTab);

  useEffect(() => {
    void prepareFolders().catch(() => undefined);
  }, []);

  useModalBack(true, onClose);

  const tabs: { id: ScanCenterTab; label: string; count?: number }[] = [
    { id: "folders", label: t("Folders") },
    { id: "activity", label: t("Last scans") },
    { id: "missing", label: t("Missing files"), count: missing },
    { id: "duplicates", label: t("Duplicates") },
  ];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("Scan Center")}
      className="pointer-events-auto fixed inset-0 z-[170] flex items-center justify-center bg-black/72 px-4 backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(760px,86vh)] w-full max-w-[760px] flex-col gap-4 overflow-hidden rounded-3xl border border-edge-soft bg-elevated/95 px-7 py-6 shadow-[0_30px_80px_-25px_rgba(0,0,0,0.85)] animate-in zoom-in-95 fade-in duration-200">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[19px] font-medium tracking-tight text-ink">{t("Scan Center")}</h2>
          <button
            type="button"
            autoFocus
            data-tv-initial-focus
            data-tv-modal-close
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-canvas/40 text-ink-subtle transition-colors hover:bg-canvas/60 hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>
        <div role="tablist" className="flex flex-wrap gap-1.5">
          {tabs.map(({ id, label, count }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex h-9 items-center gap-2 rounded-full px-4 text-[12.5px] font-semibold transition-colors ${
                tab === id
                  ? "bg-ink text-canvas"
                  : "text-ink-muted hover:bg-canvas/50 hover:text-ink"
              }`}
            >
              {label}
              {!!count && <span className="tabular-nums opacity-70">{count}</span>}
            </button>
          ))}
        </div>
        {active && <Progress active={active} waiting={queue.length} />}
        <div role="tabpanel" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {tab === "folders" && <FoldersPane />}
          {tab === "activity" && <ActivityPane />}
          {tab === "missing" && <MissingPane />}
          {tab === "duplicates" && <DuplicatesPane />}
        </div>
      </div>
    </div>,
    document.body,
  );
}
