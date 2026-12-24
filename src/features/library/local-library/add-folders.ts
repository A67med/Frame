import { localLibraryReady } from "@/features/library/local-library";
import { addFolder } from "@/features/library/local-library/folders";
import { restoreRemovedBelow } from "@/features/library/local-library/removals";
import { scanFolders } from "@/features/library/local-library/scan-service";

/**
 * Adds folders to the library and scans them. Adding a folder on purpose also
 * brings back files below it that were removed from the library before.
 */
export async function addAndScan(paths: readonly string[]): Promise<void> {
  // Removals made while the library was loading are saved again once it is ready.
  await localLibraryReady();
  const folders = new Set<string>();
  for (const path of paths) {
    restoreRemovedBelow(path);
    folders.add(addFolder(path).folder.path);
  }
  await scanFolders([...folders]);
}

/** Opens the folder picker and adds what was chosen. */
export async function pickAndAddFolders(): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: true });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (paths.length > 0) void addAndScan(paths);
}
