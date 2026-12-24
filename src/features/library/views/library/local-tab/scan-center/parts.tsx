import type { ButtonHTMLAttributes, ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { FolderOpen } from "lucide-react";
import { useT } from "@/lib/i18n";

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function formatWhen(at: number): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The folder picker, or null when it was closed. */
export async function pickFolder(startAt?: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, defaultPath: startAt });
  return typeof picked === "string" ? picked : null;
}

export function TextButton({
  tone = "quiet",
  className = "",
  ...props
}: { tone?: "quiet" | "solid" | "danger" } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const tones = {
    quiet: "bg-raised text-ink-muted hover:bg-canvas/70 hover:text-ink",
    solid: "bg-ink text-canvas hover:bg-ink/90",
    danger: "bg-raised text-danger hover:bg-danger hover:text-white",
  };
  return (
    <button
      type="button"
      {...props}
      className={`flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold transition-colors disabled:cursor-default disabled:opacity-45 ${tones[tone]} ${className}`}
    />
  );
}

export function IconButton({
  label,
  danger = false,
  ...props
}: { label: string; danger?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...props}
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-raised text-ink-muted transition-colors disabled:opacity-40 ${
        danger ? "hover:bg-danger hover:text-white" : "hover:bg-canvas/70 hover:text-ink"
      }`}
    />
  );
}

export function RevealButton({ path }: { path: string }) {
  const t = useT();
  return (
    <IconButton
      label={t("Show in folder")}
      onClick={() => void revealItemInDir(path).catch(() => undefined)}
    >
      <FolderOpen size={14} strokeWidth={2.2} />
    </IconButton>
  );
}

export function EmptyNote({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 px-1 py-10 text-center">
      <p className="text-[14px] font-semibold text-ink">{title}</p>
      <p className="mx-auto max-w-[46ch] text-[12.5px] leading-relaxed text-ink-muted">
        {children}
      </p>
    </div>
  );
}

export function Message({ tone, children }: { tone: "info" | "error"; children: ReactNode }) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={`rounded-xl px-3.5 py-2.5 text-[12.5px] leading-relaxed ${
        tone === "error" ? "bg-danger/15 text-danger" : "bg-canvas/50 text-ink"
      }`}
    >
      {children}
    </p>
  );
}
