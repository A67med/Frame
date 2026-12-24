import { useMemo } from "react";
import { useLocalLibrary, type LocalEntry } from "@/features/library/local-library";
import { findDuplicates, type DuplicateGroup } from "@/features/library/local-library/duplicates";
import { episodeLabel } from "@/features/library/local-library/player-src";
import { parseLocalEntry } from "@/features/library/local-library/versions";
import { useT } from "@/lib/i18n";
import { fmtBytes } from "@/views/downloads/downloads-format";
import { EmptyNote, RevealButton } from "./parts";

const SHOWN = 100;

function describe(entry: LocalEntry): string {
  const { resolution, codec, source, edition } = parseLocalEntry(entry);
  return [entry.resolution ?? resolution, source, codec, edition, fmtBytes(entry.size ?? null)]
    .filter((part) => part && !["unknown", "other"].includes(part.toLowerCase()))
    .join(" · ");
}

function Group({ group }: { group: DuplicateGroup }) {
  const [first] = group.entries;
  const episode = episodeLabel(first);
  return (
    <li className="flex flex-col gap-1 rounded-2xl bg-canvas/40 px-4 py-3 ring-1 ring-edge-soft">
      <span className="text-[13.5px] font-semibold text-ink">
        {first.title}
        <span className="ms-2 text-[12px] font-normal text-ink-muted">{episode ?? first.year}</span>
      </span>
      {group.entries.map((entry) => (
        <div key={entry.id} className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <span
              dir="ltr"
              className="truncate text-start text-[12px] text-ink-muted"
              title={entry.path}
            >
              {entry.path}
            </span>
            <span className="text-[11.5px] text-ink-subtle">{describe(entry)}</span>
          </div>
          <RevealButton path={entry.path} />
        </div>
      ))}
    </li>
  );
}

function Section({
  title,
  help,
  groups,
}: {
  title: string;
  help: string;
  groups: DuplicateGroup[];
}) {
  const t = useT();
  if (groups.length === 0) return null;
  return (
    <section className="flex flex-col gap-2.5">
      <header className="flex flex-col gap-0.5">
        <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
        <p className="text-[12.5px] leading-relaxed text-ink-muted">{help}</p>
      </header>
      <ul className="flex flex-col gap-2">
        {groups.slice(0, SHOWN).map((group) => (
          <Group key={group.key} group={group} />
        ))}
      </ul>
      {groups.length > SHOWN && (
        <p className="text-[12px] text-ink-subtle">
          {t("and {n} more", { n: groups.length - SHOWN })}
        </p>
      )}
    </section>
  );
}

export function DuplicatesPane() {
  const t = useT();
  const entries = useLocalLibrary();
  const groups = useMemo(() => findDuplicates(entries), [entries]);
  const identical = groups.filter((group) => group.kind === "identical");
  const extra = identical.reduce((sum, group) => sum + group.extraBytes, 0);
  if (groups.length === 0)
    return (
      <EmptyNote title={t("No duplicates")}>
        {t("Copies of the same file, and other versions of the same title, are listed here.")}
      </EmptyNote>
    );
  return (
    <div className="flex flex-col gap-7">
      <Section
        title={t("Copies of the same file")}
        help={t(
          "Same size and same content where checked. The extra copies take up {size}. Frame never deletes your files, so open the folder to decide.",
          { size: fmtBytes(extra) || "0 KB" },
        )}
        groups={identical}
      />
      <Section
        title={t("Other versions of the same title")}
        help={t(
          "Different files, such as another resolution or edition. You may want to keep them.",
        )}
        groups={groups.filter((group) => group.kind === "versions")}
      />
    </div>
  );
}
