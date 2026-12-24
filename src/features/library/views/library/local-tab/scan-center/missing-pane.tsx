import { useMemo, useState } from "react";
import { FileSearch, FolderSearch, Trash2 } from "lucide-react";
import {
  dropLocalEntries,
  useLocalLibrary,
  type LocalEntry,
} from "@/features/library/local-library";
import { episodeLabel } from "@/features/library/local-library/player-src";
import {
  applyRelocatedFile,
  checkRelocatedFile,
  findMissingIn,
  reconnectMissing,
} from "@/features/library/local-library/relocate";
import { confirmDialog } from "@/lib/dialog";
import { useT } from "@/lib/i18n";
import { EmptyNote, IconButton, Message, pickFolder, TextButton } from "./parts";

export function useMissingEntries(): LocalEntry[] {
  const entries = useLocalLibrary();
  return useMemo(() => entries.filter((entry) => entry.missingSince != null), [entries]);
}

const SHOWN = 200;

export function MissingPane() {
  const t = useT();
  const missing = useMissingEntries();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const run = async (work: () => Promise<{ tone: "info" | "error"; text: string } | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await work());
    } catch (error) {
      console.warn("[local-library] could not reconnect files", error);
      setMessage({ tone: "error", text: t("That could not be read. Nothing was changed.") });
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    const place = await pickFolder();
    if (!place) return;
    await run(async () => {
      const pairs = await findMissingIn(place);
      if (pairs.length === 0)
        return { tone: "error", text: t("None of the missing files were found there.") };
      reconnectMissing(pairs);
      return {
        tone: "info",
        text: t("Reconnected {n} files. Watch history and your corrections were kept.", {
          n: pairs.length,
        }),
      };
    });
  };

  const locate = async (entry: LocalEntry) => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: false });
    if (typeof picked !== "string") return;
    await run(async () => {
      const check = await checkRelocatedFile(entry, picked);
      if (check.kind === "unreadable")
        return { tone: "error", text: t("That could not be read. Nothing was changed.") };
      if (check.kind === "different") {
        const ok = await confirmDialog(
          t("This is not the same file as before. Use it for {title} anyway?", {
            title: entry.title,
          }),
        );
        if (!ok) return null;
      }
      applyRelocatedFile(entry, check.file);
      return { tone: "info", text: t("File reconnected.") };
    });
  };

  const removeAll = async () => {
    const ok = await confirmDialog(
      t("Remove {n} missing files from your library? Their corrections are lost.", {
        n: missing.length,
      }),
    );
    if (ok) dropLocalEntries(new Set(missing.map((entry) => entry.id)));
  };

  return (
    <div className="flex flex-col gap-3">
      {message && <Message tone={message.tone}>{message.text}</Message>}
      {missing.length === 0 ? (
        <EmptyNote title={t("No missing files")}>
          {t(
            "Files that were moved are found again by themselves. If one is gone, it is listed here instead of disappearing from your library.",
          )}
        </EmptyNote>
      ) : (
        <>
          <p className="text-[12.5px] leading-relaxed text-ink-muted">
            {t(
              "These files are no longer where they were. If you moved them, show Frame the new folder and it matches them by content.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <TextButton tone="solid" disabled={busy} onClick={() => void search()}>
              <FolderSearch size={14} strokeWidth={2.2} />
              {busy ? t("Looking for your files…") : t("Look in a folder")}
            </TextButton>
            <TextButton tone="danger" disabled={busy} onClick={() => void removeAll()}>
              {t("Remove all from library")}
            </TextButton>
          </div>
          <ul className="flex flex-col divide-y divide-edge-soft">
            {missing.slice(0, SHOWN).map((entry) => {
              const episode = episodeLabel(entry);
              return (
                <li key={entry.id} className="flex items-center gap-3 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13.5px] font-medium text-ink">
                      {entry.title}
                      {episode && (
                        <span className="ms-2 text-[12px] font-normal text-ink-muted">
                          {episode}
                        </span>
                      )}
                    </span>
                    <span
                      dir="ltr"
                      className="truncate text-start text-[11.5px] text-ink-subtle"
                      title={entry.path}
                    >
                      {entry.path}
                    </span>
                  </div>
                  <IconButton
                    label={t("Choose the file")}
                    disabled={busy}
                    onClick={() => void locate(entry)}
                  >
                    <FileSearch size={14} strokeWidth={2.2} />
                  </IconButton>
                  <IconButton
                    danger
                    label={t("Remove from library")}
                    disabled={busy}
                    onClick={() => dropLocalEntries(new Set([entry.id]))}
                  >
                    <Trash2 size={14} strokeWidth={2.2} />
                  </IconButton>
                </li>
              );
            })}
          </ul>
          {missing.length > SHOWN && (
            <p className="text-[12px] text-ink-subtle">
              {t("and {n} more", { n: missing.length - SHOWN })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
