import { Unplug } from "lucide-react";
import type { LocalEntry } from "@/features/library/local-library";
import { useT } from "@/lib/i18n";

/**
 * Shared, stable-identity props for every local card. Selection is passed as a
 * per-card boolean rather than the Set, so replacing the Set on each toggle
 * doesn't defeat React.memo across the whole grid.
 */
export type LocalCardProps = {
  selectMode: boolean;
  onToggleSelect: (ids: string[], range?: boolean) => void;
  onFixMatch: (entries: LocalEntry | LocalEntry[]) => void;
  onExport: (entries: LocalEntry | LocalEntry[]) => void;
  onOpenDetail: (entry: LocalEntry) => void;
  /** Explains a title whose files cannot be reached instead of failing to play it. */
  onUnavailable: (entry: LocalEntry) => void;
};

/** Says why a title cannot be played right now. */
export function UnavailableBadge({ entry }: { entry: LocalEntry }) {
  const t = useT();
  return (
    <span className="absolute bottom-2 start-2 inline-flex items-center gap-1 rounded-md bg-canvas/90 px-2 py-0.5 text-[10.5px] font-semibold text-amber-500">
      <Unplug size={11} strokeWidth={2.2} />
      {entry.missingSince != null ? t("File missing") : t("Not connected")}
    </span>
  );
}

export function CardIconButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={title}
      title={title}
      className="flex h-7 w-7 items-center justify-center rounded-full bg-canvas/70 text-ink opacity-0 shadow-[0_2px_8px_rgba(0,0,0,0.4)] transition-opacity duration-200 hover:bg-canvas/90 group-hover:opacity-100"
    >
      {children}
    </button>
  );
}
