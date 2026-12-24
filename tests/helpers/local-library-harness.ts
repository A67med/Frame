import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { LocalEntry } from "../../src/features/library/local-library.ts";
import type {
  ScannedFile,
  ScanReport,
} from "../../src/features/library/local-library/scan-types.ts";

const BASE = "@/features/library/local-library";

/** The library, its folders and the scan service over a pretend disk. */
export function localLibraryHarness({ online = true, tmdbKey = "key" } = {}) {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const navigator = { onLine: online };
  let persisted: LocalEntry[] = [];
  /** What each folder answers. A folder that is absent is an unplugged drive. */
  const disk = new Map<string, ScannedFile[]>();
  const locked = new Set<string>();
  const looked: string[] = [];
  const calls: { command: string; args: any }[] = [];
  const settings = { tmdbKey, localMinFileSizeMb: 50, localScanMode: null };
  let beforeReport: (() => void) | null = null;

  const mounted = (path: string) =>
    [...disk.keys()].find((folder) => path.startsWith(`${folder}/`));
  const invoke = async (command: string, args: any) => {
    calls.push({ command, args });
    if (command === "library_probe_paths")
      return args.paths.map(({ path, folder }: { path: string; folder?: string }) => {
        if (disk.has(path)) return "exists";
        const home = folder && disk.has(folder) ? folder : mounted(path);
        if (!home || locked.has(path)) return "unavailable";
        return disk.get(home)!.some((file) => file.path === path) ? "exists" : "missing";
      });
    if (command === "library_scan_folder") {
      beforeReport?.();
      const files = disk.get(args.request.folder);
      const report: ScanReport = {
        files: (files ?? []).filter(
          (file) =>
            !locked.has(file.path) &&
            !args.request.exclude.some((path: string) => file.path.startsWith(`${path}/`)),
        ),
        skipped: [],
        skippedCounts: {},
        issues: [...locked].map((path) => ({ path, kind: "accessDenied" })),
        issueCount: locked.size,
        foldersRead: 1,
        cancelled: false,
        unavailable: !files,
      };
      return report;
    }
    if (command === "library_cancel_scan") return null;
    throw new Error(`unexpected command ${command}`);
  };

  const modules: Record<string, unknown> = {
    react: { useSyncExternalStore: () => undefined },
    "@tauri-apps/api/core": { invoke },
    "@tauri-apps/api/event": { listen: async () => () => undefined },
    "@/lib/episode-span": { parseEpisodeSpan: () => null },
    "@/lib/storage-recovery": {
      setItemWithRecovery: (key: string, value: string) => {
        values.set(key, value);
        return true;
      },
    },
    "@/lib/settings/load": { loadStoredSettings: () => settings },
    [`${BASE}/storage`]: {
      loadLocalLibraryStore: async () => persisted,
      saveLocalLibraryStore: async (entries: LocalEntry[]) => {
        persisted = entries;
        return true;
      },
    },
    [`${BASE}/sidecars`]: { clearSidecarCache() {} },
    [`${BASE}/build-entry`]: {
      buildEntry: async (file: ScannedFile, _mode: unknown, key: string | null) => {
        looked.push(file.path);
        const answered = key != null && navigator.onLine;
        return {
          ...file,
          id: `id:${file.path}`,
          title: answered ? `Title ${file.filename}` : file.filename,
          type: "movie",
          year: null,
          addedAt: 1,
          tmdbId: answered ? 100 + looked.length : null,
          pendingMatch: answered ? undefined : true,
        } as LocalEntry;
      },
    },
  };
  const load = (path: string) => {
    const output = ts.transpileModule(readFileSync(`src/features/library/${path}.ts`, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const module = { exports: {} as any };
    new Function("require", "module", "exports", "localStorage", "navigator", output)(
      (name: string) => {
        assert.ok(name in modules, `unexpected import ${name}`);
        return modules[name];
      },
      module,
      module.exports,
      localStorage,
      navigator,
    );
    modules[`@/features/library/${path}`] = module.exports;
    return module.exports;
  };
  const removals = load("local-library/removals");
  load("local-library/entry-state");
  const library = load("local-library");
  load("local-library/scan-plan");
  const folders = load("local-library/folders");
  const service = load("local-library/scan-service");
  const relocate = load("local-library/relocate");
  return {
    disk,
    locked,
    looked,
    calls,
    settings,
    navigator,
    removals,
    library,
    folders,
    service,
    relocate,
    onScan: (run: (() => void) | null) => {
      beforeReport = run;
    },
    paths: () =>
      library
        .readLocalLibrary()
        .map((entry: LocalEntry) => entry.path)
        .sort(),
    find: (path: string): LocalEntry =>
      library.readLocalLibrary().find((entry: LocalEntry) => entry.path === path),
  };
}

export function videoFile(path: string, patch: Partial<ScannedFile> = {}): ScannedFile {
  const filename = path.split("/").pop()!;
  return {
    path,
    filename,
    size: 100,
    modified: 1,
    nfoModified: null,
    fingerprint: `print:${filename}`,
    subtitlePaths: [],
    ...patch,
  };
}
