// Liveboard core types: explicit data model, zero implicit state machines.
// Designed to conform to Plannotator Inbox's append-only record log + cursor-resumable SSE
// model so standalone web, Plannotator Inbox, and Native Swift desktop all share one contract.

export const LIVEBOARD_SCHEMA_VERSION = 1 as const;

export type ThemeMode = "light" | "dark";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Explicit camera transform in world space: screenPx = worldPx * zoom + offset. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** Explicit top-level viewing mode: never inferred from booleans. */
export type ViewMode =
  | { readonly kind: "boards" }
  | { readonly kind: "canvas" }
  | {
      readonly kind: "focus";
      readonly screenId: string;
      readonly returnCamera: Camera;
    };

/** Explicit active tool for canvas and focus interaction. */
export type ActiveTool = "select" | "comment" | "draw" | "arrow" | "rect";

// ---------------------------------------------------------------------------
// Capture specification (Playwright-aligned, inspired by Live Maps)

export type Locator =
  | {
      readonly kind: "role";
      readonly role: string;
      readonly name?: string;
      readonly nth?: number;
    }
  | { readonly kind: "label"; readonly value: string; readonly nth?: number }
  | { readonly kind: "text"; readonly value: string; readonly nth?: number }
  | { readonly kind: "testid"; readonly value: string; readonly nth?: number }
  | { readonly kind: "css"; readonly value: string; readonly nth?: number };

export interface WaitCondition {
  readonly gone?: boolean;
  readonly selected?: boolean;
  readonly checked?: boolean;
  readonly expanded?: boolean;
}

export type CaptureStep =
  | { readonly kind: "go"; readonly url: string }
  | { readonly kind: "click"; readonly locator: Locator }
  | { readonly kind: "hover"; readonly locator: Locator }
  | { readonly kind: "fill"; readonly locator: Locator; readonly text: string }
  | { readonly kind: "press"; readonly keys: string }
  | {
      readonly kind: "wait";
      readonly locator: Locator;
      readonly condition?: WaitCondition;
    };

export interface CaptureCookie {
  readonly name: string;
  readonly value: string;
  readonly url?: string;
  readonly domain?: string;
  readonly path?: string;
}

export interface CaptureSpec {
  readonly url: string;
  readonly viewport?: Size;
  readonly deviceScaleFactor?: number;
  readonly colorScheme?: ThemeMode;
  readonly fullPage?: boolean;
  readonly cookies?: readonly CaptureCookie[];
  readonly localStorage?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly steps?: readonly CaptureStep[];
  readonly settleMs?: number;
}

// ---------------------------------------------------------------------------
// Domain entities (persisted as full snapshots in the append-only JSONL log)

export interface Board {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** Optional project path on disk (for Plannotator Inbox scoping). */
  readonly projectPath: string | null;
  /** Linked Inbox thread IDs referencing this board (like PR refs in thread headers). */
  readonly threadIds: readonly string[];
  /** Ordered list of Page IDs in this board (each Page is its own clean canvas). */
  readonly pageOrder: readonly string[];
  readonly sectionOrder: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export type PageKind = "page" | "storyboard" | "divider";

export interface Page {
  readonly id: string;
  readonly boardId: string;
  /** "page" is a static-screen canvas; "storyboard" is a stepped workflow journey; "divider" is a sidebar separator. */
  readonly kind?: PageKind;
  readonly title: string;
  readonly description: string | null;
  /** Optional workflow request prompt authored from the UI for an agent to fulfill over MCP or Inbox. */
  readonly requestPrompt?: string | null;
  /** Explicit lifecycle state for UI-requested storyboards. */
  readonly requestStatus?: "pending" | "ready" | null;
  readonly sectionOrder: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

/** Optional storyboard beat metadata attached to a screen/card on a Storyboard page. */
export interface StoryboardBeatMeta {
  /** "user" = human-facing UI screen; "system" = behind-the-scenes automated step. */
  readonly kind: "user" | "system";
  /** Short action label on the arrow leading into this beat (e.g. "Clicks Send invite"). */
  readonly transitionLabel?: string | null;
  /** Optional branch tag (e.g. "Card declined", "Signed in"). */
  readonly branchLabel?: string | null;
}

/** Ephemeral live viewer state reported by the UI so agents know what the human is looking at. */
export interface ViewerFocus {
  readonly boardId: string;
  readonly pageId: string | null;
  readonly screenId: string | null;
  readonly annotationId: string | null;
  readonly mode: "canvas" | "focus";
  readonly updatedAt: string;
}

export type AgentActivityKind = "creating" | "updating" | "deleting" | "thinking";

/** Ephemeral server-owned live working status for an agent operating on a board/screen. */
export interface ScreenActivity {
  readonly id?: string;
  readonly screenId: string;
  readonly boardId: string;
  readonly pageId?: string | null;
  readonly sectionId?: string | null;
  readonly title?: string | null;
  readonly kind?: AgentActivityKind;
  readonly label: string;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly startedAt: string;
}

/** Supported local agent harnesses for one-click MCP auto-install and status inspection. */
export type AgentHarnessId =
  | "claude"
  | "codex"
  | "cursor"
  | "opencode"
  | "antigravity"
  | "pi"
  | "gemini"
  | "vscode"
  | "windsurf"
  | "qwen"
  | "zed"
  | "kiro"
  | "hermes"
  | "other";

export interface AgentConnectionInfo {
  readonly id: AgentHarnessId;
  readonly label: string;
  readonly description: string;
  readonly detected: boolean;
  readonly connected: boolean;
  readonly canAutoInstall: boolean;
  readonly configPath: string | null;
  readonly manualLabel: string;
  readonly manualSnippet: string;
  readonly deepLinkUrl?: string | null;
  readonly note?: string;
}

export interface AgentConnectionsStatus {
  readonly serverUrl: string;
  readonly mcpUrl: string;
  readonly stdioCommand: readonly string[];
  readonly connectPrompt: string;
  readonly agents: readonly AgentConnectionInfo[];
}

export interface Section {
  readonly id: string;
  readonly boardId: string;
  /** Page this section belongs to (null on legacy single-canvas records). */
  readonly pageId: string | null;
  readonly title: string;
  readonly description: string | null;
  /** Max artboards per row in this section before wrapping to a new row (default 4). */
  readonly columns: number | null;
  readonly screenOrder: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface ScreenImage {
  /** Content-addressed SHA-256 hex digest (stored at assets/<hash>.png). */
  readonly hash: string;
  /** Natural image pixel width (e.g. 2880 for a 2x 1440px capture). */
  readonly naturalWidth: number;
  /** Natural image pixel height. */
  readonly naturalHeight: number;
  /** Logical world display width on canvas (e.g. 1440). */
  readonly width: number;
  /** Logical world display height on canvas (e.g. 900). */
  readonly height: number;
  readonly contentType: "image/png" | "image/webp" | "image/jpeg";
}

/** Content-addressed HTML mockup or interactive prototype attached to a screen. */
export interface ScreenHtml {
  /** Content-addressed SHA-256 hex digest (stored at assets/<hash>.html). */
  readonly hash: string;
  readonly width: number;
  readonly height: number;
  /** When true, Focus mode defaults to live interactive iframe mode. */
  readonly interactive: boolean;
}

/** Proposal classification for a screen or storyboard beat (diff lifecycle). */
export type ProposalKind = "change" | "addition" | "removal";

export interface ScreenProposal {
  readonly kind: ProposalKind;
  /** Short plain-English description of what changed or why it is proposed. */
  readonly summary?: string | null;
}

/** Explicit kind for a per-screen state variant: normal UI state vs proposed before/after diff. */
export type ScreenStateKind = "state" | "proposed";

/** Named interactive next-state or proposed diff attached directly to a screen (no cyclic graph clutter). */
export interface ScreenStateVariant {
  readonly id: string;
  /** "state" for normal interactive UI states; "proposed" for before-vs-after proposed changes. */
  readonly kind?: ScreenStateKind;
  /** Short action button label, e.g. "Click Share", "Card declined", "Path A". */
  readonly label: string;
  readonly description?: string | null;
  /** When proposing alternatives, marks the agent's recommended option (auto-surfaced to the front). */
  readonly recommended?: boolean;
  /** Inline swapped image for this state (when null/omitted, uses targetScreenId). */
  readonly image?: ScreenImage | null;
  /** Optional interactive HTML document for this state. */
  readonly html?: ScreenHtml | null;
  /** Optional link to transition to another existing screen ID on the board. */
  readonly targetScreenId?: string | null;
  readonly captureSpec?: CaptureSpec | null;
  readonly createdAt: string;
}

/** Explicit decision state on a screen with proposed options (aligned with Plannotator Inbox's open -> picked model). */
export interface ScreenDecision {
  readonly status: "open" | "picked";
  /** State ID chosen by the human (or "current" if they explicitly chose to keep Before). Null while open. */
  readonly pickedStateId: string | null;
  /** Agent-recommended state ID (auto-surfaced to the front while status is "open"). */
  readonly recommendedStateId: string | null;
  readonly updatedAt: string;
}

/** Compact historical version entry (content-addressed hash reference — zero duplicated bytes on disk). */
export interface ScreenVersionEntry {
  readonly version: number;
  readonly image: ScreenImage;
  readonly html?: ScreenHtml | null;
  readonly capturedAt: string;
  readonly summary?: string | null;
}

export interface Screen {
  readonly id: string;
  readonly boardId: string;
  readonly sectionId: string;
  readonly title: string;
  /** Live URL of this screen (for "Open live" and recapture), null for non-web uploads. */
  readonly url: string | null;
  /** Human-readable route or identifier (e.g. "/w/northwind/docs/plan.md"). */
  readonly route: string | null;
  /** Named state or persona label (e.g. "Signed in · Share dialog open"). */
  readonly stateLabel: string | null;
  readonly persona: string | null;
  readonly theme: ThemeMode | null;
  readonly commit: string | null;
  readonly note: string | null;
  /** Optional storyboard beat metadata (step kind, incoming transition label, branch). */
  readonly beat?: StoryboardBeatMeta | null;
  /** Optional proposal diff classification (proposed change, addition, or removal). */
  readonly proposal?: ScreenProposal | null;
  /** Optional explicit decision record when proposed alternatives exist on this screen. */
  readonly decision?: ScreenDecision | null;
  /** Monotonic version number incremented each time the base screen content updates in place (v1, v2, v3…). */
  readonly version?: number;
  /** Prior version snapshots (newest first, up to 10) kept by content hash when a screen updates in place. */
  readonly history?: readonly ScreenVersionEntry[];
  /** Optional explicit world position; when null, the Paper-style layout engine places it. */
  readonly position: Point | null;
  readonly image: ScreenImage;
  /** Optional live HTML mockup or interactive prototype (rendered in Focus mode, with 2x PNG snapshot on Canvas). */
  readonly html?: ScreenHtml | null;
  /** Optional vertically stacked next-state / proposed-change variants attached to this screen. */
  readonly states?: readonly ScreenStateVariant[];
  /** Stored capture recipe so any screen can be recaptured deterministically later. */
  readonly captureSpec: CaptureSpec | null;
  readonly capturedAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

/**
 * Pure front-face resolver for Canvas & Focus:
 * 1. Human's explicit persisted pick (`decision.status === "picked"` -> picked state, or null if "current").
 * 2. Agent's recommended proposal (`decision.recommendedStateId` or `variant.recommended`).
 * 3. Latest proposed change (so humans always see the latest proposed state on top, never stale Before).
 * 4. Base screen (`null`).
 */
export function resolveFrontStateId(screen: Screen): string | null {
  const states = screen.states ?? [];
  if (states.length === 0) return null;
  if (screen.decision?.status === "picked") {
    if (screen.decision.pickedStateId === "current" || !screen.decision.pickedStateId) {
      return null;
    }
    if (states.some((s) => s.id === screen.decision!.pickedStateId)) {
      return screen.decision.pickedStateId;
    }
  }
  const proposed = states.filter((s) => s.kind === "proposed");
  if (proposed.length === 0) return null;
  if (
    screen.decision?.recommendedStateId &&
    proposed.some((s) => s.id === screen.decision!.recommendedStateId)
  ) {
    return screen.decision.recommendedStateId;
  }
  const flagged = proposed.find((s) => s.recommended);
  if (flagged) return flagged.id;
  return proposed[proposed.length - 1]!.id;
}

// ---------------------------------------------------------------------------
// Annotations & Markup (modeled up front in screen-local 0..1 coordinates for Slice 2)

export interface AnnotationReply {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export type MarkupElement =
  | {
      readonly id: string;
      readonly kind: "freehand";
      readonly color: string;
      readonly strokeWidth: number;
      /** Screen-local normalized coordinates (0..1 relative to screen width/height). */
      readonly points: readonly Point[];
    }
  | {
      readonly id: string;
      readonly kind: "arrow";
      readonly color: string;
      readonly strokeWidth: number;
      readonly from: Point;
      readonly to: Point;
    }
  | {
      readonly id: string;
      readonly kind: "rect";
      readonly color: string;
      readonly strokeWidth: number;
      readonly rect: Rect;
    };

export interface ScreenAnnotation {
  readonly id: string;
  readonly boardId: string;
  readonly screenId: string;
  readonly number: number;
  /** Anchor point in screen-local normalized coordinates (0..1). */
  readonly anchor: Point;
  readonly author: string;
  readonly body: string;
  readonly markup: readonly MarkupElement[];
  readonly replies: readonly AnnotationReply[];
  readonly status: "open" | "resolved";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

// ---------------------------------------------------------------------------
// Full hydrated board view (returned by GET /api/liveboard/boards/:id)

export interface BoardSnapshot {
  readonly seq: number;
  readonly board: Board;
  readonly pages: readonly Page[];
  readonly sections: readonly Section[];
  readonly screens: readonly Screen[];
  /** Soft-deleted screens preserved in the append-only log (newest deleted first) so humans can inspect & restore them. */
  readonly deletedScreens?: readonly Screen[];
  readonly annotations: readonly ScreenAnnotation[];
}

export interface BoardSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly projectPath: string | null;
  readonly threadIds: readonly string[];
  readonly pageCount: number;
  readonly storyboardCount?: number;
  readonly sectionCount: number;
  readonly screenCount: number;
  readonly proposalCount?: number;
  readonly openAnnotationCount: number;
  /** Up to 3 content-addressed PNG hashes for Figma-style board card previews. */
  readonly previewHashes?: readonly string[];
  readonly updatedAt: string;
  readonly archivedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Append-only JSONL record log + cursor-resumable SSE event contract
// Matches Plannotator Inbox's single-writer JSONL log + monotonic seq cursor.

export type LogRecordPayload =
  | { readonly kind: "board"; readonly record: Board }
  | { readonly kind: "page"; readonly record: Page }
  | { readonly kind: "section"; readonly record: Section }
  | { readonly kind: "screen"; readonly record: Screen }
  | { readonly kind: "annotation"; readonly record: ScreenAnnotation };

export interface LogRecord {
  readonly v: typeof LIVEBOARD_SCHEMA_VERSION;
  readonly seq: number;
  readonly at: string;
  readonly payload: LogRecordPayload;
}

export type LiveboardEvent = LogRecord;

/** Discovery registry written to `<dataDir>/liveboard.json` (mirrors Inbox's `inbox.json`). */
export interface LiveboardRegistry {
  readonly v: typeof LIVEBOARD_SCHEMA_VERSION;
  readonly pid: number;
  readonly port: number;
  readonly url: string;
  readonly version: string;
  readonly serverSession: string;
  readonly startedAt: string;
  readonly dataDir: string;
}
