import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useLibraryFolders } from "@/features/library/local-library/folders";
import { restoreRemovedBelow } from "@/features/library/local-library/removals";
import { scanFolders, useScanState } from "@/features/library/local-library/scan-service";
import type {
  FolderScanResult,
  FolderScanStatus,
  FolderScanSummary,
  IssueKind,
  SkipReason,
} from "@/features/library/local-library/scan-types";
import { useT } from "@/lib/i18n";
import { fmtBytes } from "@/views/downloads/downloads-format";
import { baseName, EmptyNote, formatWhen, Message, TextButton } from "./parts";

type Tr = ReturnType<typeof useT>;

/** Enough to recognise what happened without drawing thousands of rows. */
const SHOWN = 100;

const SKIP_ORDER: SkipReason[] = [
  "unsupported",
  "tooSmall",
  "excluded",
  "fileType",
  "tooDeep",
  "link",
];

function skipText(t: Tr, reason: SkipReason): { title: string; help: string } {
  switch (reason) {
    case "tooSmall":
      return {
        title: t("Smaller than the minimum size"),
        help: t("Lower the minimum size in the folder's options to include them."),
      };
    case "excluded":
      return {
        title: t("In a folder you excluded"),
        help: t("Stop excluding the folder in its options to include them."),
      };
    case "unsupported":
      return {
        title: t("Not a type Frame adds by itself"),
        help: t("Add the type to the folder's options to include them."),
      };
    case "fileType":
      return {
        title: t("Not one of the types chosen for this folder"),
        help: t("Add the type to the folder's options to include them."),
      };
    case "tooDeep":
      return {
        title: t("Below the folder levels you set"),
        help: t("Raise the number of levels in the folder's options to include them."),
      };
    case "link":
      return {
        title: t("Links to other folders or files"),
        help: t("Links are not followed. Add the real folder instead."),
      };
  }
}

function issueText(t: Tr, kind: IssueKind): string {
  switch (kind) {
    case "accessDenied":
      return t("Windows did not let Frame read this. Check the folder's permissions, then rescan.");
    case "vanished":
      return t("This disappeared during the scan. Rescan to check again.");
    case "unreadable":
      return t("This could not be read. Check the drive or network connection, then rescan.");
  }
}

function statusText(t: Tr, status: FolderScanStatus): string | null {
  switch (status) {
    case "ok":
      return null;
    case "partial":
      return t("Some places could not be read. Nothing in them was marked as missing.");
    case "cancelled":
      return t("Stopped before the end. What was already added is kept.");
    case "unavailable":
      return t("The folder is not connected. Plug in the drive or check the network, then rescan.");
    case "failed":
      return t("The scan failed. Your library was not changed. Try again.");
  }
}

function summaryText(t: Tr, summary: FolderScanSummary): string {
  const parts = [
    summary.added > 0 && t("{n} new", { n: summary.added }),
    summary.updated > 0 && t("{n} updated", { n: summary.updated }),
    summary.moved > 0 && t("{n} moved", { n: summary.moved }),
    summary.returned > 0 && t("{n} back again", { n: summary.returned }),
    summary.missing > 0 && t("{n} missing", { n: summary.missing }),
    summary.skipped > 0 && t("{n} skipped", { n: summary.skipped }),
    summary.issues > 0 && t("{n} problems", { n: summary.issues }),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : t("Nothing changed");
}

function Details({
  title,
  help,
  count,
  children,
}: {
  title: string;
  help?: string;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-2 rounded-lg py-1.5 text-start text-[12.5px] text-ink transition-colors hover:text-accent"
      >
        <ChevronDown
          size={14}
          className={`shrink-0 text-ink-subtle transition-transform ${open ? "" : "-rotate-90 rtl:rotate-90"}`}
        />
        <span className="min-w-0 flex-1">{title}</span>
        <span className="shrink-0 tabular-nums text-ink-muted">{count}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-1.5 pb-2 ps-6">
          {help && <p className="text-[12px] leading-snug text-ink-muted">{help}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

function Paths({ items, total }: { items: { path: string; note?: string }[]; total: number }) {
  const t = useT();
  const shown = items.slice(0, SHOWN);
  return (
    <>
      {shown.map(({ path, note }) => (
        <div key={path} className="flex items-baseline gap-3 text-[11.5px]">
          <span dir="ltr" className="min-w-0 flex-1 break-all text-start text-ink-muted">
            {path}
          </span>
          {note && <span className="shrink-0 text-ink-subtle">{note}</span>}
        </div>
      ))}
      {total > shown.length && (
        <p className="text-[11.5px] text-ink-subtle">
          {t("and {n} more", { n: total - shown.length })}
        </p>
      )}
    </>
  );
}

function ResultDetails({ result }: { result: FolderScanResult }) {
  const t = useT();
  const issues = useMemo(() => {
    const out = new Map<IssueKind, string[]>();
    for (const { kind, path } of result.issues) out.set(kind, [...(out.get(kind) ?? []), path]);
    return [...out];
  }, [result.issues]);
  return (
    <div className="flex flex-col">
      {issues.map(([kind, paths]) => (
        <Details key={kind} title={issueText(t, kind)} count={paths.length}>
          <Paths items={paths.map((path) => ({ path }))} total={paths.length} />
        </Details>
      ))}
      {result.added.length > 0 && (
        <Details title={t("New files")} count={result.added.length}>
          <Paths items={result.added.map((path) => ({ path }))} total={result.added.length} />
        </Details>
      )}
      {result.updated.length > 0 && (
        <Details title={t("Changed files")} count={result.updated.length}>
          <Paths items={result.updated.map((path) => ({ path }))} total={result.updated.length} />
        </Details>
      )}
      {result.moved.length > 0 && (
        <Details
          title={t("Moved or renamed files")}
          help={t("Watch history and your corrections stayed with them.")}
          count={result.moved.length}
        >
          <Paths items={result.moved.map(({ to }) => ({ path: to }))} total={result.moved.length} />
        </Details>
      )}
      {SKIP_ORDER.map((reason) => {
        const count = result.skippedCounts[reason] ?? 0;
        if (count === 0) return null;
        const { title, help } = skipText(t, reason);
        const items = result.skipped
          .filter((item) => item.reason === reason)
          .map(({ path, size }) => ({ path, note: fmtBytes(size) }));
        return (
          <Details key={reason} title={title} help={help} count={count}>
            <Paths items={items} total={count} />
          </Details>
        );
      })}
      {result.removedByUser > 0 && (
        <div className="flex items-center gap-3 py-1.5 text-[12.5px] text-ink">
          <span className="min-w-0 flex-1">
            {t("{n} files you removed from your library were left out.", {
              n: result.removedByUser,
            })}
          </span>
          <TextButton
            onClick={() => {
              restoreRemovedBelow(result.folder);
              void scanFolders([result.folder]);
            }}
          >
            {t("Add them back")}
          </TextButton>
        </div>
      )}
    </div>
  );
}

export function ActivityPane() {
  const t = useT();
  const folders = useLibraryFolders();
  const { results } = useScanState();
  const scanned = folders
    .filter((folder) => folder.lastScan)
    .sort((a, b) => (b.lastScan?.at ?? 0) - (a.lastScan?.at ?? 0));

  if (scanned.length === 0)
    return (
      <EmptyNote title={t("No scans yet")}>
        {t("After a scan you can see here what was added, changed or left out, and why.")}
      </EmptyNote>
    );

  return (
    <div className="flex flex-col gap-3">
      {scanned.map((folder) => {
        const result = results[folder.path];
        const summary = result?.summary ?? folder.lastScan;
        if (!summary) return null;
        const problem = statusText(t, summary.status);
        return (
          <section
            key={folder.path}
            className="flex flex-col gap-2 rounded-2xl bg-canvas/40 px-4 py-3.5 ring-1 ring-edge-soft"
          >
            <header className="flex flex-wrap items-baseline gap-x-3">
              <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">
                {baseName(folder.path)}
              </h3>
              <span className="text-[12px] text-ink-subtle">{formatWhen(summary.at)}</span>
            </header>
            <p className="text-[12.5px] text-ink-muted">{summaryText(t, summary)}</p>
            {problem && (
              <Message tone={summary.status === "failed" ? "error" : "info"}>{problem}</Message>
            )}
            {result && <ResultDetails result={result} />}
          </section>
        );
      })}
    </div>
  );
}
