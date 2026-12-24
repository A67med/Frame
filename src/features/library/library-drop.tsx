import { useEffect, useRef, useState } from "react";
import { useView } from "@/app/navigation/view";
import { isVideoFile } from "@/features/library/local-library";
import { playerSrcForPath } from "@/features/library/local-library/open-path";
import { addAndScan } from "@/features/library/local-library/add-folders";
import { confirmDialog } from "@/lib/dialog";
import { useT } from "@/lib/i18n";

async function foldersAmong(paths: readonly string[]): Promise<string[]> {
  const { stat } = await import("@tauri-apps/plugin-fs");
  const kinds = await Promise.all(
    paths.map((path) =>
      stat(path).then(
        (info) => info.isDirectory,
        () => false,
      ),
    ),
  );
  return paths.filter((_, i) => kinds[i]);
}

/** Plays a video dropped on the window and offers to add a dropped folder. */
export function LibraryDrop() {
  const t = useT();
  const { openPlayer } = useView();
  const [over, setOver] = useState(false);
  const handle = useRef<(paths: string[]) => Promise<void>>(async () => undefined);
  handle.current = async (paths) => {
    const video = paths.find(isVideoFile);
    if (video) {
      openPlayer(await playerSrcForPath(video));
      return;
    }
    const folders = await foldersAmong(paths);
    if (folders.length === 0) return;
    const ok = await confirmDialog(
      folders.length === 1
        ? t("Add {path} to your library?", { path: folders[0] })
        : t("Add these {n} folders to your library?", { n: folders.length }),
    );
    if (ok) await addAndScan(folders);
  };

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "enter") setOver(payload.paths.length > 0);
          else if (payload.type === "leave") setOver(false);
          else if (payload.type === "drop") {
            setOver(false);
            void handle.current(payload.paths).catch((error: unknown) => {
              console.warn("[library] could not open dropped files", error);
            });
          }
        }),
      )
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  if (!over) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[180] flex items-center justify-center bg-canvas/75">
      <p className="rounded-2xl bg-elevated px-6 py-4 text-[15px] font-medium text-ink shadow-[0_20px_60px_-20px_rgba(0,0,0,0.7)] ring-1 ring-edge">
        {t("Drop a video to play it, or a folder to add it to your library")}
      </p>
    </div>
  );
}
