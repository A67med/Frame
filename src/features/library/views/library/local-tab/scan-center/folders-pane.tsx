import { useMemo, useState } from "react";
import {
  Folder,
  FolderPlus,
  FolderSearch,
  RefreshCw,
  Settings2,
  Trash2,
  Unplug,
} from "lucide-react";
import { removeLocalFolder, useLocalLibrary } from "@/features/library/local-library";
import {
  forgetFolder,
  useLibraryFolders,
  type LibraryFolder,
} from "@/features/library/local-library/folders";
import { pickAndAddFolders } from "@/features/library/local-library/add-folders";
import { applyRelocation, planRelocation } from "@/features/library/local-library/relocate";
import { scanFolders, useScanState } from "@/features/library/local-library/scan-service";
import { confirmDialog } from "@/lib/dialog";
import { useT } from "@/lib/i18n";
import { FolderOptions } from "./folder-options";
import {
  baseName,
  EmptyNote,
  formatWhen,
  IconButton,
  Message,
  pickFolder,
  TextButton,
} from "./parts";

export function FoldersPane() {
  const t = useT();
  const folders = useLibraryFolders();
  const entries = useLocalLibrary();
  const { active, queue, unavailable } = useScanState();
  const [editing, setEditing] = useState<string | null>(null);
  const [locating, setLocating] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const { folder } of entries) if (folder) out.set(folder, (out.get(folder) ?? 0) + 1);
    return out;
  }, [entries]);

  const remove = async (folder: LibraryFolder) => {
    const ok = await confirmDialog(
      t("Remove this folder and its {n} items? Files on your disk are not deleted.", {
        n: counts.get(folder.path) ?? 0,
      }),
    );
    if (!ok) return;
    removeLocalFolder(folder.path);
    forgetFolder(folder.path);
  };

  const locate = async (folder: LibraryFolder) => {
    const place = await pickFolder();
    if (!place || place === folder.path) return;
    setMessage(null);
    setLocating(folder.path);
    try {
      const plan = await planRelocation(folder, place);
      const total = plan ? plan.pairs.length + plan.unmatched : 0;
      if (!plan) {
        setMessage({
          tone: "error",
          text: t("That folder could not be read. Nothing was changed."),
        });
      } else if (total > 0 && plan.pairs.length === 0) {
        setMessage({
          tone: "error",
          text: t("None of this folder's files were found there. Nothing was changed."),
        });
      } else {
        const ok = await confirmDialog(
          t("Found {found} of {total} files there. Use this folder from now on?", {
            found: plan.pairs.length,
            total,
          }),
        );
        if (!ok) return;
        void applyRelocation(plan);
        setMessage({
          tone: "info",
          text: t("Folder reconnected. Watch history and your corrections were kept."),
        });
      }
    } catch (error) {
      console.warn("[local-library] could not relocate a folder", error);
      setMessage({ tone: "error", text: t("That folder could not be read. Nothing was changed.") });
    } finally {
      setLocating(null);
    }
  };

  const status = (folder: LibraryFolder): string => {
    if (locating === folder.path) return t("Looking for your files…");
    if (active?.folder === folder.path) return t("Scanning");
    if (queue.includes(folder.path)) return t("Waiting to be scanned");
    if (unavailable.includes(folder.path))
      return t("Not connected. Its titles are kept until the drive is back.");
    if (!folder.lastScan) return t("Not scanned yet");
    const when = formatWhen(folder.lastScan.at);
    if (folder.lastScan.status === "ok") return t("Last scanned {when}", { when });
    if (folder.lastScan.status === "partial")
      return t("Last scanned {when}. Some places could not be read.", { when });
    return folder.lastSuccessAt
      ? t("The last scan did not finish. Last complete scan: {when}", {
          when: formatWhen(folder.lastSuccessAt),
        })
      : t("The last scan did not finish.");
  };

  return (
    <div className="flex flex-col gap-3">
      {message && <Message tone={message.tone}>{message.text}</Message>}
      {folders.length === 0 && (
        <EmptyNote title={t("No folders yet")}>
          {t("Add the folders where you keep movies and shows. Nothing is copied or moved.")}
        </EmptyNote>
      )}
      {folders.map((folder) => {
        const offline = unavailable.includes(folder.path);
        const busy = active?.folder === folder.path || queue.includes(folder.path);
        const count = counts.get(folder.path) ?? 0;
        return (
          <div
            key={folder.path}
            className="flex flex-col gap-4 rounded-2xl bg-canvas/40 px-4 py-3.5 ring-1 ring-edge-soft"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
              <span className={`shrink-0 ${offline ? "text-amber-500" : "text-ink-muted"}`}>
                {offline ? <Unplug size={20} /> : <Folder size={20} />}
              </span>
              <div className="flex min-w-[200px] flex-1 flex-col">
                <span className="truncate text-[14px] font-semibold text-ink">
                  {baseName(folder.path)}
                  <span className="ms-2 text-[12px] font-normal text-ink-muted">
                    {count === 1 ? t("1 file") : t("{n} files", { n: count })}
                  </span>
                </span>
                <span
                  dir="ltr"
                  className="truncate text-start text-[11.5px] text-ink-subtle"
                  title={folder.path}
                >
                  {folder.path}
                </span>
                <span className="text-[12px] leading-snug text-ink-muted">{status(folder)}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <IconButton
                  label={t("Rescan")}
                  disabled={busy}
                  onClick={() => void scanFolders([folder.path])}
                >
                  <RefreshCw size={14} strokeWidth={2.2} />
                </IconButton>
                <IconButton
                  label={t("The folder is somewhere else now")}
                  disabled={busy || locating != null}
                  onClick={() => void locate(folder)}
                >
                  <FolderSearch size={14} strokeWidth={2.2} />
                </IconButton>
                <IconButton
                  label={t("Folder options")}
                  aria-expanded={editing === folder.path}
                  onClick={() => setEditing((open) => (open === folder.path ? null : folder.path))}
                >
                  <Settings2 size={14} strokeWidth={2.2} />
                </IconButton>
                <IconButton
                  danger
                  label={t("Remove folder")}
                  disabled={busy}
                  onClick={() => void remove(folder)}
                >
                  <Trash2 size={14} strokeWidth={2.2} />
                </IconButton>
              </div>
            </div>
            {editing === folder.path && (
              <FolderOptions folder={folder} onClose={() => setEditing(null)} />
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2 pt-1">
        <TextButton tone="solid" onClick={() => void pickAndAddFolders()}>
          <FolderPlus size={14} strokeWidth={2.2} />
          {t("Add folder")}
        </TextButton>
        {folders.length > 1 && (
          <TextButton
            disabled={active != null}
            onClick={() => void scanFolders(folders.map((folder) => folder.path))}
          >
            <RefreshCw size={14} strokeWidth={2.2} />
            {t("Scan all folders")}
          </TextButton>
        )}
      </div>
    </div>
  );
}
