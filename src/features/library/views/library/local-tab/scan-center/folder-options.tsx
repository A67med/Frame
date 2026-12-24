import { useState, type ReactNode } from "react";
import { FolderMinus, X } from "lucide-react";
import {
  dropLocalEntries,
  readLocalLibrary,
  type LocalEntry,
} from "@/features/library/local-library";
import {
  isInside,
  parseExtensions,
  updateFolder,
  type LibraryFolder,
} from "@/features/library/local-library/folders";
import { scanFolders } from "@/features/library/local-library/scan-service";
import type { ScanMode } from "@/features/library/local-library/scan-types";
import { Dropdown } from "@/components/dropdown";
import { confirmDialog } from "@/lib/dialog";
import { useT } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { IconButton, pickFolder, TextButton } from "./parts";

const FIELD =
  "h-9 w-full rounded-[10px] border border-edge-soft bg-canvas/60 px-3 text-[13px] text-ink outline-none placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function Option({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-semibold text-ink">{label}</span>
      {children}
      <span className="text-[11.5px] leading-snug text-ink-subtle">{help}</span>
    </label>
  );
}

function wholeNumber(text: string): number | null {
  const value = Number.parseInt(text, 10);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Titles that new exclusions would leave behind in the library. */
function entriesInside(paths: readonly string[]): LocalEntry[] {
  return readLocalLibrary().filter((entry) => paths.some((path) => isInside(entry.path, path)));
}

export function FolderOptions({ folder, onClose }: { folder: LibraryFolder; onClose: () => void }) {
  const t = useT();
  const { settings } = useSettings();
  const [mode, setMode] = useState<ScanMode | "auto">(folder.mode ?? "auto");
  const [depth, setDepth] = useState(folder.maxDepth?.toString() ?? "");
  const [size, setSize] = useState(folder.minSizeMb?.toString() ?? "");
  const [types, setTypes] = useState(folder.extensions?.join(", ") ?? "");
  const [exclude, setExclude] = useState(folder.exclude);
  const [watch, setWatch] = useState(folder.watch);
  const [note, setNote] = useState<string | null>(null);

  const addExclusion = async () => {
    const picked = await pickFolder(folder.path);
    if (!picked) return;
    if (!isInside(picked, folder.path) || isInside(folder.path, picked)) {
      setNote(t("Choose a folder inside this one."));
      return;
    }
    setNote(null);
    setExclude((list) => (list.includes(picked) ? list : [...list, picked]));
  };

  const saveAndScan = async () => {
    const left = entriesInside(exclude.filter((path) => !folder.exclude.includes(path)));
    if (left.length > 0) {
      const ok = await confirmDialog(
        t(
          "{n} files from the excluded folders are in your library. Take them out? Files on your disk are not deleted.",
          { n: left.length },
        ),
      );
      if (ok) dropLocalEntries(new Set(left.map((entry) => entry.id)));
    }
    updateFolder(folder.path, {
      mode: mode === "auto" ? null : mode,
      maxDepth: wholeNumber(depth),
      minSizeMb: wholeNumber(size),
      extensions: parseExtensions(types),
      exclude,
      watch,
    });
    onClose();
    void scanFolders([folder.path]);
  };

  return (
    <div className="flex flex-col gap-5 border-t border-edge-soft pt-4">
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-semibold text-ink">{t("Titles come from")}</span>
          <Dropdown
            value={mode}
            onChange={(value) => setMode(value as ScanMode | "auto")}
            ariaLabel={t("Titles come from")}
            options={[
              { value: "auto", label: t(".nfo files, otherwise TMDB") },
              { value: "tmdb", label: t("TMDB only") },
              { value: "nfo", label: t(".nfo files and local artwork first") },
            ]}
          />
          <span className="text-[11.5px] leading-snug text-ink-subtle">
            {t("Titles you corrected yourself always stay as you set them.")}
          </span>
        </div>
        <Option
          label={t("File types")}
          help={t("Leave empty for the usual video types. Example: mkv, mp4, vob")}
        >
          <input
            value={types}
            onChange={(e) => setTypes(e.target.value)}
            placeholder={t("Usual video types")}
            className={FIELD}
          />
        </Option>
        <Option
          label={t("Minimum file size in MB")}
          help={t("Leave empty to use the size from Settings.")}
        >
          <input
            type="number"
            min={0}
            value={size}
            onChange={(e) => setSize(e.target.value)}
            placeholder={String(settings.localMinFileSizeMb)}
            className={FIELD}
          />
        </Option>
        <Option
          label={t("Folder levels to read")}
          help={t("Leave empty to read every folder inside. 0 reads only this folder.")}
        >
          <input
            type="number"
            min={0}
            value={depth}
            onChange={(e) => setDepth(e.target.value)}
            placeholder={t("All")}
            className={FIELD}
          />
        </Option>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-[12.5px] font-semibold text-ink">{t("Excluded folders")}</span>
        {exclude.map((path) => (
          <div key={path} className="flex items-center gap-2">
            <span
              dir="ltr"
              className="min-w-0 flex-1 truncate text-start text-[12px] text-ink-muted"
              title={path}
            >
              {path}
            </span>
            <IconButton
              label={t("Stop excluding")}
              onClick={() => setExclude((list) => list.filter((item) => item !== path))}
            >
              <X size={14} strokeWidth={2.2} />
            </IconButton>
          </div>
        ))}
        {note && <p className="text-[12px] text-danger">{note}</p>}
        <TextButton onClick={() => void addExclusion()} className="self-start">
          <FolderMinus size={14} strokeWidth={2.2} />
          {t("Exclude a folder")}
        </TextButton>
      </div>

      <label className="flex items-center gap-2.5 text-[12.5px] text-ink">
        <input
          type="checkbox"
          checked={watch}
          onChange={(e) => setWatch(e.target.checked)}
          className="h-4 w-4 accent-accent"
        />
        {t("Pick up changes in this folder automatically")}
      </label>

      <div className="flex justify-end gap-2">
        <TextButton onClick={onClose}>{t("Cancel")}</TextButton>
        <TextButton tone="solid" onClick={() => void saveAndScan()}>
          {t("Save and scan")}
        </TextButton>
      </div>
    </div>
  );
}
