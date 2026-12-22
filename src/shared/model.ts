/**
 * Domain types shared by the extension host and the webview (issue #3).
 *
 * This file is PURE: no `vscode`, no DOM, no Node and no `@opencode/client` imports.
 * `types: []` in `src/shared/tsconfig.json` blocks ambient globals; the neutrality test
 * (`neutrality.test.ts`, plus the ESLint rule of issue #4) blocks package imports. The
 * shapes are semantic and wire-independent: the host adapter (issues #9/#14) translates
 * opencode v2 events into these types, so the webview never sees a `V2Event`.
 *
 * Provenance: the shapes were derived by reading `types.d.ts` of `@opencode/client@2.0.32`
 * and the code at tag v2.0.32 (20/10/2026). HYPOTHESIS: none of them has been observed
 * against a running opencode server; if issues #8/#9 see another shape, the change should
 * stay inside the host adapter.
 */

/** Any JSON value; used where opencode sends free-form data (tool input, metadata). */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue };

/**
 * Error shown to the user. `code` is the opencode `_tag` when it comes from the server, or ours.
 *
 * `message` and `detail` are a free-text channel to the webview. The host MUST strip the server
 * URL, port and any credential from them before sending (architecture rule 1): client transport
 * errors can embed `http://127.0.0.1:PORT`. No field of this type is sanitized here.
 */
export type ErrorInfo = { code: string; message: string; detail?: string };

/**
 * Provider/model pair as opencode names it. `id` is the CATALOG id (`ModelInfo.id`), not the
 * provider's API model id. An absent `variant` means "default": the host normalizes the
 * `variant: "default"` the server echoes back (VERIFIED, issue #23 spike, opencode 2.0.32,
 * Windows 11, 21/10/2026). The webview never sends `"default"` either (issue #61): "Default" is the
 * reference without a `variant`, and the host drops the string if it arrives anyway.
 */
export type ModelRef = { providerID: string; id: string; variant?: string };

/**
 * One model of the catalog the user can pick (issue #23), as the host maps `ModelInfo` of
 * `GET /api/model`. `free` is true when every cost entry is zero for both input and output.
 * `contextLimit` is `limit.context` in tokens. The server only lists ENABLED models of AVAILABLE
 * providers, in its own order (newest first, free ones first when no session is started).
 * VERIFIED shape against a real opencode 2.0.32 (issue #23 spike, Windows 11, 21/10/2026: ten
 * models, all of provider `opencode`, all free); a paid provider was never listed (no credentials).
 */
export type ModelOption = {
  providerID: string;
  id: string;
  name: string;
  status: 'alpha' | 'beta' | 'deprecated' | 'active';
  contextLimit: number;
  free: boolean;
  variants: string[];
  /**
   * True when the model reads images: `capabilities.input` includes `"image"`, the same reading as
   * upstream's app (`global-sync/utils.ts`). Read in the client types; a model that does not read
   * them is told so by the server instead of failing (issue #30).
   */
  images: boolean;
};

/** Provider that owns some models of the catalog (`GET /api/provider`, available ones only). */
export type ProviderOption = { id: string; name: string };

/**
 * Agent the user can choose (issue #24): only the SELECTABLE ones (`mode !== "subagent"` and not
 * `hidden`, the filter of opencode's own `agent.ts` at v2.0.32). `id` ("build") is what a session
 * and `switchAgent` use; `name` ("Build") is only a label.
 */
export type AgentOption = { id: string; name: string; description?: string };

/**
 * Slash command the user can run (issue #33): `name` is what `session.command` takes, WITHOUT the
 * leading `/` and possibly containing `/`, `:` or spaces (sub-folders of a command folder, MCP
 * prompts); `description` is the server's one-liner. The server does not say where a command comes
 * from (built-in, project, MCP) nor which arguments it takes (`CommandInfo` is `{ name,
 * description? }`, read in the client types of 2.0.32), so neither is invented here.
 */
export type CommandOption = { name: string; description?: string };

/**
 * A command a mod registered (E10-mods, phase 3), as the "/" menu lists it. `name` is the QUALIFIED
 * `<modId>:<command>` the user types and `mod.command.run` carries; `modId` says which mod owns it
 * so the menu can show it. It is a {@link CommandOption}, so the same filter and popup list it next
 * to the server's commands, which win when a name clashes.
 */
export type ModCommandOption = CommandOption & { modId: string };

/**
 * The status line one mod pinned above the composer (E10-mods, phase 3). Everything is plain text
 * the webview prints as text, never as markup: `text` (at most 120 characters, capped by the mods
 * wire), `tooltip` (at most 500) and `modName`. `command` is the QUALIFIED name of a command of the
 * same mod (`<modId>:<command>`) that the band's button runs, and is present only when that command
 * exists. `severity` is always set (`info` when the mod gave none).
 */
export type ModBand = {
  modId: string;
  modName: string;
  text: string;
  tooltip?: string;
  severity: 'info' | 'warning' | 'error';
  command?: string;
};

/**
 * One mod of the mods list, as the toggle popover shows it (E10-mod-toggles, issue #181).
 * `enabled` is the user's per-workspace choice (false when the id is in the disabled list);
 * `state` is what that choice and the host make of it: `disabled` exactly when `enabled` is false,
 * otherwise the Worker's own state (`starting`, `active`, `failed`), or `stopped` when the mod has no
 * Worker (the global `openVsCode.mods.enabled` switch is off, or the Worker is not up yet). `error`
 * is set only for `failed`. All texts come from `mod.json` or from the Worker and are printed as
 * plain text.
 */
export type ModEntry = {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
  state: 'starting' | 'active' | 'failed' | 'stopped' | 'disabled';
  error?: string;
};

/** A folder of the mods root that discovery refused, with the reason (no switch: nothing to toggle). */
export type ModSkipped = { folder: string; reason: string };

/**
 * Everything the mods popover shows (E10-mod-toggles). `enabled` is the machine-wide
 * `openVsCode.mods.enabled` switch (the webview never writes it); `persisted` is false in a window
 * with no folder, where the per-mod choices last only until the window closes.
 */
export type ModsListing = {
  enabled: boolean;
  persisted: boolean;
  mods: ModEntry[];
  skipped: ModSkipped[];
};

/**
 * What the host knows about the server's models, agents and commands (issues #23/#24/#33), pushed
 * to the webview in the `catalog` message and replaced whole whenever it reloads.
 *
 * `commands` is ABSENT when the list could not be read (never read, or `command.list` failed and
 * there was no previous list) and `[]` when the server has none: the UI says different things in
 * each case ("could not be loaded" vs "no commands available"), so absence must not stand for empty.
 * A missing CATALOG (none received yet) is a third state, "Loading commands…", told apart by the
 * webview from the catalog itself.
 *
 * `serverDefault` is `model.default()` (the config `model` if enabled, else the first available);
 * `defaultAgent` is the first of `agent.list()` (the server puts the default first);
 * `preferredModel` is what the host proposes for a NEW session after applying the precedence
 * `openVsCode.defaultModel` setting > last used model > nothing (then the server default applies).
 * It is always one of `models`. Provenance: VERIFIED against a real opencode 2.0.32 (issue
 * #23/#24 spike, Windows 11, 21/10/2026); the server never validates a model or agent choice, so
 * the host checks against this very catalog before applying one.
 */
export type Catalog = {
  models: ModelOption[];
  providers: ProviderOption[];
  agents: AgentOption[];
  commands?: CommandOption[];
  serverDefault?: ModelRef;
  defaultAgent?: string;
  preferredModel?: ModelRef;
};

/**
 * Token counters of one assistant message (or of a whole session, see {@link SessionUsage}).
 * `input` is the NON-cached input: the cached part travels in `cacheRead`/`cacheWrite`
 * (`usage.ts` of opencode core, `input: nonCachedInputTokens`, read at tag v2.0.32), so the
 * prompt size is the sum of the three. VERIFIED by the planner spike (opencode 2.0.32, Windows 11,
 * 22/10/2026); not re-run here: `{input:4912, output:2, reasoning:0, cache:{read:4096, write:0}}`
 * and `{input:48, output:2, cache.read:8960}` for the same prompt in two sessions, both summing to
 * 9010 (plan line "Real: 4912+2+4096 = 9010 y 48+2+8960 = 9010").
 */
export type TokenUsage = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
};

/**
 * Accumulated usage of a whole session (issue #25): `SessionInfo.cost`/`tokens` of the REST list
 * and the data of `session.usage.updated`. `cost` is USD computed by the SERVER (never derived in
 * the client). The totals include the title generation and the compaction, which no assistant
 * message carries, so they are NOT the sum of the messages. VERIFIED by the planner spike
 * (opencode 2.0.32, Windows 11, 22/10/2026); not re-run here: after one turn `usage.updated`,
 * `session.get` and `session.list` held the same `{input:4951, output:4, cache.read:4608}` (plan
 * line "tras el turno `usage.updated` = `GET` = `list` = `{input:4951, output:4,
 * cache.read:4608}`").
 * HYPOTHESIS: a paid model was never seen (the 9 listed models are free, `cost: 0`).
 */
export type SessionUsage = { cost: number; tokens: TokenUsage };

/**
 * Row of the session list. Timestamps are epoch milliseconds.
 *
 * `parentID` is the session that SPAWNED this one (a subagent child); `forkOf` is the session this
 * one was FORKED from (issue #21). They are different relations: a fork is a ROOT session (no
 * `parentID`) that only remembers its origin, so it shows up in the list of roots while a subagent
 * child does not. VERIFIED against opencode 2.0.32 (fork spike, Windows 11, 21/10/2026).
 */
export type SessionSummary = {
  id: string;
  title?: string;
  parentID?: string;
  forkOf?: string;
  agent?: string;
  model?: ModelRef;
  createdAt: number;
  updatedAt: number;
  outcome?: 'succeeded' | 'failed' | 'interrupted';
  /** Accumulated usage (issue #25); volatile on the wire, so a resync repairs a missed update. */
  usage?: SessionUsage;
};

/**
 * One tool call of a subagent child session, already slimmed by the host (E2-subagent-monitor,
 * issue #189) so it can travel in `subagent.activity` without carrying a `write` or `edit` whole.
 *
 * `input` holds only primitive values, strings cut to the host's cap (`slimInput` and `MAX_INPUT_VALUE_CHARS` of `sessionActivity.ts`); the webview
 * builds a minimal `ToolPart` from it and reuses the normal tool summary, so there is no second
 * tool mapping. `error` is the failure text of an `error` call. SYNTHETIC until a real subagent turn
 * is observed: the shape comes from the plan, not from a recorded stream.
 */
export type SubagentTool = {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'error';
  input: JsonObject;
  error?: string;
};

/**
 * What the host digests about ONE direct child session of a session the pane shows (issue #189).
 * Agent, title, cost, outcome and busy/idle live in `SessionSummary` and `statuses`, not here.
 *
 * `running` is the host's reading of the child's execution; `since` (epoch ms) is when the current
 * execution started and `endedAt` when the last one ended, either may be absent after a resync that
 * saw no events. `toolCount` is the number of tool calls seen; `partial` says it is a lower bound
 * (the host read at most one page of messages, shown as "N+"). `recent` is the last tool calls,
 * oldest first, at most 3 of them (`RECENT_TOOLS` of `sessionActivity.ts`).
 */
export type SubagentActivity = {
  sessionID: string;
  parentID: string;
  running: boolean;
  since?: number;
  endedAt?: number;
  toolCount: number;
  partial?: boolean;
  recent: SubagentTool[];
};

/**
 * Live state of a session. `nextAt` of `retry` is an epoch-milliseconds timestamp.
 *
 * `error` means "not running; the last execution failed" (issue #14: opencode 2.0.32 publishes
 * `session.execution.failed`, never a status event). It goes back to `busy` on the next
 * `session.execution.started`, so the UI can show the error and still accept another prompt.
 *
 * `since` of `busy` (issue #188) is the epoch-milliseconds time the execution started, taken from
 * the `created` of the `session.execution.started` event (the event has no time of its own and
 * `SessionActive` is just `{type:'running'}`). Absent when the host only knows the session is
 * running from a REST snapshot, so a consumer must not assume it.
 */
export type SessionStatus =
  | { type: 'idle' }
  | { type: 'busy'; since?: number }
  | { type: 'retry'; attempt: number; message: string; nextAt: number }
  | { type: 'error'; error: ErrorInfo };

/**
 * One user prompt that opencode admitted into the inbox of a session but has not delivered to the
 * model yet (issue #188). `id` is the inbox id, which is also the id of the user message once it is
 * delivered. `delivery` is how it will be delivered: `queue` after the running turn, `steer` into it.
 * `files` is only how many attachments it carries, so the list stays small (the content never
 * travels). The host keeps the text as the server sent it and does not cut it.
 */
export type QueuedPrompt = {
  id: string;
  text: string;
  delivery: 'steer' | 'queue';
  files: number;
};

/**
 * One instruction pinned to a session (issue #188): an entry of the server's per-session
 * instruction store, which the model reads as `<context key="…">value</context>` in its system
 * prompt. `key` is the server key (the host generates `note-<base36>` for the ones the user adds
 * and shows the others as they are). `text` is the value when it is a string; a value of another
 * JSON type (written by another client) arrives as its JSON text with `json: true`, so the user
 * can see it and remove it but the host never rewrites it.
 */
export type InstructionView = {
  key: string;
  text: string;
  json: boolean;
};

/** File attached to a user message. Never carries the file contents (no base64). */
export type AttachmentInfo = { name?: string; mime: string; uri?: string };

/**
 * One message of a session. Assistant content lives in `Part`s, keyed by message id.
 * `notice` is one line of text in the conversation. The only producer is the compaction of a
 * session (issue #125): `compaction` is its state, drawn as "Compacting the conversation…",
 * "Conversation compacted" or "Compaction failed: <message>". The REST message and the stream give
 * the same id (the id of the inbox item that asked for it), so a notice is updated in place.
 * Synthetic, system and model-switched messages of the server are still not shown.
 */
export type MessageInfo =
  | { kind: 'user'; id: string; createdAt: number; text: string; files: AttachmentInfo[] }
  | {
      kind: 'assistant';
      id: string;
      createdAt: number;
      completedAt?: number;
      agent: string;
      model: ModelRef;
      finish?: 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'unknown';
      error?: ErrorInfo;
      cost?: number;
      tokens?: TokenUsage;
    }
  | {
      kind: 'notice';
      id: string;
      createdAt: number;
      text: string;
      compaction?: 'running' | 'completed' | 'failed';
    };

/**
 * Output item of a finished tool call. A `file` item never carries base64, like
 * {@link AttachmentInfo}: the host drops a `data:` URI, so `uri` is present only for a real
 * location (`file://`).
 */
export type ToolOutput =
  { type: 'text'; text: string } | { type: 'file'; uri?: string; mime: string; name?: string };

/**
 * Lifecycle of a tool call. While `streaming`, `input` is the raw JSON text still arriving
 * (`part.delta` with `field: "input"` appends to it); afterwards it is the parsed object.
 *
 * Tool names in opencode 2.0.32 (`plugin/internal.ts@843a6c51`, read): `shell`, `read`, `edit`,
 * `write`, `patch`, `grep`, `glob`, `webfetch`, `websearch`, `skill`, `question`, `subagent`, plus
 * MCP tools with free names. (v1 called them `bash` and `task`; `list` is gone. `todowrite` is
 * back in 2.2, in `core/src/tool/plugin/todo.ts@v2.2.7`, behind the `todo` flag, which is off in
 * release builds (`core/src/flag.ts`, read, never run); the extension has no todo UI.)
 */
export type ToolState =
  | { status: 'streaming'; input: string }
  | { status: 'running'; input: JsonObject; metadata?: JsonObject }
  | { status: 'completed'; input: JsonObject; output: ToolOutput[]; metadata?: JsonObject }
  | {
      status: 'error';
      input: JsonObject;
      error: ErrorInfo;
      output?: ToolOutput[];
      metadata?: JsonObject;
    };

/**
 * Content block of an assistant message.
 *
 * Identity: opencode v2 gives `text` and `reasoning` blocks NO id, so the host synthesizes a
 * positional one with `contentPartId(messageID, index)` (index = position in the message's
 * `content[]`). `tool` blocks keep the opencode tool id, because permissions and forms
 * reference it (`ToolRef.partID`).
 */
export type Part =
  | { type: 'text'; id: string; text: string }
  | { type: 'reasoning'; id: string; text: string; completed: boolean }
  | { type: 'tool'; id: string; name: string; state: ToolState };

/**
 * One file of the "Changed files" list (issue #31): what the agent changed in the open session,
 * from the first user message to the last one (decision of Sergio, 23/10/2026, Engram #1152).
 *
 * `path` is what the user sees and what the webview echoes back in `session.diff.open`: relative to
 * the SERVED folder, with `/` separators. It is an opaque key for the webview; the host only opens
 * a path it listed itself for that session (`sessionDiff.ts`). `binary` is true for a file the
 * server sent with an EMPTY patch (a binary); `tooLarge` for one whose patch it cut for size (a
 * header without hunks but with real counts, so the counts are shown). The two are exclusive and
 * neither can be opened as a diff: the row is still listed, but opening it shows the file instead
 * (issue #32 split `tooLarge` off `binary`, pending item of #31, so the row can say why).
 *
 * Provenance: the wire shape (`FileDiffInfo`: `file`, `patch`, `additions`, `deletions`, `status`)
 * was read in `@opencode/client@2.0.32` and `core/src/session/diff.ts@843a6c51`; HYPOTHESIS that a
 * real server answers like that, because no real turn that edits files has been observed yet.
 */
export type ChangedFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  binary: boolean;
  tooLarge: boolean;
};

/**
 * A revert the user prepared in the open session (issue #32): the history from `messageID` on (that
 * user message included) is hidden and the files the agent touched after it were put back on disk.
 * `files` is what the revert CHANGED ON DISK, seen from the revert: `added` = the revert recreated a
 * file the agent had deleted, `deleted` = the revert removed a file the agent had created, with the
 * counts of that move (the opposite sign of what the agent did). Empty outside a git repository
 * (the server takes no snapshot there) or when the revert was staged without files.
 * Provenance: `SessionRevert` of `@opencode/client@2.0.32` (`messageID`, `files?: FileDiffInfo[]`),
 * read and, for `messageID` and an empty `files`, observed against a real opencode 2.0.32 (Windows
 * 11, 23/10/2026, a `shell` message, no model); HYPOTHESIS for a non-empty `files` from a real turn.
 */
export type RevertState = {
  messageID: string;
  files: ChangedFile[];
};

/** Points at the tool block that triggered a permission or a form. */
export type ToolRef = { messageID: string; partID: string };

/**
 * How a session treats the permission requests of opencode (E3-work-mode). `manual` leaves them to
 * opencode's own rules (a card when they ask); `auto` makes the host answer `once` by itself, except
 * for the requests `workMode.ts` keeps for the user. The host owns the value; the webview only
 * shows it and asks to change it.
 */
export type WorkMode = 'manual' | 'auto';

/** User answer to a permission request. `reject` also rejects the pending ones of the same message (server side). */
export type PermissionDecision = 'once' | 'always' | 'reject';

/**
 * Pending permission request. `save` empty means opencode will treat "always" as "once",
 * so the UI must hide "always" (issue #18). "always" persists per project in opencode's database.
 */
export type PermissionAsk = {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save: string[];
  message?: string;
  tool?: ToolRef;
  metadata?: JsonObject;
};

/** Choice of a select-like form field. */
export type FormOption = { value: string; label: string; description?: string };

type FieldBase = { key: string; title?: string; description?: string; required?: boolean };

/**
 * Form field. Wire-only constraints (`when`, `hidden`, `pattern`, `format`, length limits) are
 * deliberately omitted: the server validates and answers with `FormInvalidAnswerError`,
 * which reaches the webview through `request.result`.
 */
export type FormField =
  | (FieldBase & {
      type: 'string';
      placeholder?: string;
      default?: string;
      options?: FormOption[];
      custom?: boolean;
    })
  | (FieldBase & {
      type: 'multiselect';
      options: FormOption[];
      minItems?: number;
      maxItems?: number;
      custom?: boolean;
      default?: string[];
    })
  | (FieldBase & { type: 'boolean'; default?: boolean })
  | (FieldBase & {
      type: 'number';
      integer: boolean;
      minimum?: number;
      maximum?: number;
      default?: number;
    })
  | (FieldBase & { type: 'external'; url: string });

/** Pending form. The `question` tool of opencode arrives as `kind: "question"`. */
export type FormAsk = {
  id: string;
  sessionID: string;
  title: string;
  kind: 'question' | 'form';
  tool?: ToolRef;
  fields: FormField[];
};

/** Answer to a form, keyed by `FormField.key`. */
export type FormAnswer = { [key: string]: string | number | boolean | string[] };

/**
 * What the host remembers about a request the user already answered (issues #56/#18), so the
 * history can say "Allowed once · Read .env" next to the tool that asked.
 *
 * opencode v2.0.32 keeps NO record of a resolved permission, and a resolved form only for ten
 * minutes in memory (read in `permission.ts` and `form.ts@843a6c51`), so this record is the only
 * source of the exact decision (once / always / reject). It lives in the host's memory and is lost
 * with the extension host (Reload Window); what the tool block itself still says afterwards is
 * derived in the webview (`toolOutcome.ts`). `at` is an epoch-milliseconds timestamp of the HOST
 * clock. It NEVER carries a form answer (a form may hold credentials) nor the feedback text: the
 * `question` tool block carries the answers and the rejection error carries the feedback, and both
 * travel as the tool state the webview already has. `resource` is only the first resource, as the
 * card shows it.
 */
export type RequestResolution =
  | {
      kind: 'permission';
      id: string;
      sessionID: string;
      tool?: ToolRef;
      at: number;
      decision: PermissionDecision;
      action: string;
      resource?: string;
      /** True when the user sent a rejection with a message (the model reads it as feedback). */
      withFeedback: boolean;
      /**
       * True when the host answered `once` by itself because the session was in Auto work mode
       * (E3-work-mode); absent when a person answered. Shown as "Allowed automatically".
       */
      auto?: true;
    }
  | {
      kind: 'form';
      id: string;
      sessionID: string;
      tool?: ToolRef;
      at: number;
      outcome: 'answered' | 'cancelled';
      formKind: 'question' | 'form';
      title: string;
      /** True when the form was dismissed with a message (the model reads it as feedback). */
      withMessage: boolean;
    };
