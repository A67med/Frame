export type ScanMode = "tmdb" | "nfo";

export type ScannedFile = {
  path: string;
  filename: string;
  size: number;
  modified?: number | null;
  fingerprint?: string | null;
  /** Newest change of a .nfo file that can describe this video. */
  nfoModified?: number | null;
  subtitlePaths?: string[];
};

export type SkipReason = "tooSmall" | "excluded" | "unsupported" | "fileType" | "tooDeep" | "link";
export type IssueKind = "accessDenied" | "vanished" | "unreadable";

export type SkippedFile = { path: string; reason: SkipReason; size: number | null };
export type ScanIssue = { path: string; kind: IssueKind };

/** What `library_scan_folder` returns. */
export type ScanReport = {
  files: ScannedFile[];
  skipped: SkippedFile[];
  skippedCounts: Partial<Record<SkipReason, number>>;
  issues: ScanIssue[];
  issueCount: number;
  foldersRead: number;
  cancelled: boolean;
  unavailable: boolean;
};

export type FolderScanStatus = "ok" | "partial" | "cancelled" | "unavailable" | "failed";

/** Everything one finished scan found, kept until the app closes. */
export type FolderScanResult = {
  folder: string;
  summary: FolderScanSummary;
  added: string[];
  updated: string[];
  moved: { from: string; to: string }[];
  skipped: SkippedFile[];
  skippedCounts: Partial<Record<SkipReason, number>>;
  issues: ScanIssue[];
  /** Files left out because the user removed them from the library. */
  removedByUser: number;
};

/** The part of a scan's result that is kept between sessions. */
export type FolderScanSummary = {
  at: number;
  status: FolderScanStatus;
  files: number;
  added: number;
  updated: number;
  moved: number;
  missing: number;
  returned: number;
  skipped: number;
  issues: number;
};
