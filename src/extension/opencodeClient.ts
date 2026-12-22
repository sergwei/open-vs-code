// Creates the `@opencode/client` instance the host uses to talk to the server it spawned
// or, with `openVsCode.serverUrl` set, to the external one it connected to (issues #9, #11). Architecture rule 1: this module, like every importer of the client, lives in
// `src/extension/**`; the webview never sees the URL, the port or the password.
//
// The client package is ESM-only (exports only the `import` condition) and the host is bundled
// to CommonJS by esbuild. VERIFIED (2026-10-20, Windows 11, esbuild 0.28.2): a bundle of
// `OpenCode.make(...)` with `--platform=node --format=cjs --target=node22` has no external
// imports (63 587 bytes, no `effect` and no `@opencode/*` left to require) and ran under Node 24.

import { OpenCode } from '@opencode/client';
import type {
  AgentListInput,
  AgentListOutput,
  CommandListInput,
  CommandListOutput,
  ConfigGetInput,
  ConfigGetOutput,
  ConfigShellsOutput,
  CredentialRemoveInput,
  ExperimentalConfigUpdateInput,
  FileDiffInfo,
  FileFindInput,
  FileFindOutput,
  FormListInput,
  FormListOutput,
  IntegrationGetInput,
  IntegrationConnectExternalInput,
  IntegrationConnectKeyInput,
  IntegrationGetOutput,
  IntegrationListInput,
  IntegrationListOutput,
  IntegrationOauthCancelInput,
  IntegrationOauthCompleteInput,
  IntegrationOauthConnectInput,
  IntegrationOauthConnectOutput,
  IntegrationOauthStatusInput,
  IntegrationOauthStatusOutput,
  ExperimentalMcpConnectInput,
  ExperimentalMcpDisconnectInput,
  ExperimentalSessionExportInput,
  ExperimentalSessionInstructionsEntryListInput,
  ExperimentalSessionInstructionsEntryPutInput,
  ExperimentalSessionInstructionsEntryRemoveInput,
  ExperimentalSessionStatsInput,
  InstructionEntryInfo,
  McpListInput,
  McpListOutput,
  McpResourceCatalogInput,
  McpResourceCatalogOutput,
  MessageListInput,
  ModelDefaultInput,
  ModelDefaultOutput,
  ModelListInput,
  ModelListOutput,
  PermissionReplyInput,
  PermissionRequestListInput,
  PermissionRequestListOutput,
  PermissionSavedInfo,
  PermissionSavedListInput,
  PermissionSavedRemoveInput,
  PluginListInput,
  PluginListOutput,
  ProviderListInput,
  ProviderListOutput,
  SessionActive,
  SessionCommandInput,
  SessionCompactInput,
  SessionCreateInput,
  SessionDiffInput,
  SessionFormCancelInput,
  SessionForkInput,
  SessionFormReplyInput,
  SessionGetInput,
  SessionInboxCancelInput,
  SessionInboxCompaction,
  SessionInboxInfo,
  SessionInboxListInput,
  SessionInboxUpdateInput,
  SessionInboxUser,
  SessionInfo,
  SessionInterruptInput,
  SessionInterruptResponse,
  SessionListInput,
  SessionMessageGetInput,
  SessionMessageInfo,
  SessionMessagesResponse,
  SessionPromptInput,
  SessionRemoveInput,
  SessionRevert,
  SessionRevertClearInput,
  SessionRevertCommitInput,
  SessionRevertStageInput,
  SessionsResponse,
  SessionSwitchAgentInput,
  SessionStatsInfo,
  SessionSwitchModelInput,
  SessionTransferData,
  SessionUpdateInput,
  V2Event,
} from '@opencode/client';
import { basicAuthHeader } from './opencodeServer';
import type { RunningServerInfo } from './serverManager';

/**
 * The slice of the client the chat controller uses. Injecting this narrow shape (instead of the
 * whole client) lets unit tests supply a small fake; the real client satisfies it structurally,
 * which the return type of {@link createOpencodeClient} enforces at compile time. Since issue #128
 * it also holds the READ calls of the settings tab (`integration`, `mcp`), used by `serverConfig.ts`
 * and never by the controller itself.
 */
export interface ChatApi {
  event: {
    subscribe(options?: {
      readonly signal?: AbortSignal;
      readonly onActivity?: () => void;
    }): AsyncIterable<V2Event>;
  };
  session: {
    list(input?: SessionListInput): Promise<SessionsResponse>;
    active(): Promise<{ [sessionID: string]: SessionActive }>;
    create(input?: SessionCreateInput): Promise<SessionInfo>;
    get(input: SessionGetInput): Promise<SessionInfo>;
    /**
     * `PATCH /api/session/:id` (issue #20): 204, empty body. A non-blank `title` publishes
     * `session.renamed` and bumps `time.updated`; a BLANK one does not clear it, it makes the
     * server run the LLM title generator, so the controller never sends one. An unknown session
     * throws `SessionNotFoundError`. VERIFIED by the planner spike against opencode 2.0.32
     * (Windows 11, 21/10/2026, node + `@opencode/client`).
     */
    update(input: SessionUpdateInput): Promise<void>;
    /**
     * `DELETE /api/session/:id` (issue #20): 204. Deletes the session AND its child sessions,
     * interrupting it first if it is busy (no `SessionBusyError`); publishes
     * `session.execution.interrupted`, a `session.deleted` per child and then the parent's, all
     * BEFORE the HTTP answer. VERIFIED by the planner spike (busy session with one child),
     * Windows 11, opencode 2.0.32, 21/10/2026.
     */
    remove(input: SessionRemoveInput): Promise<void>;
    /**
     * `POST /api/session/:id/fork` (issue #21): copies the settled history into a NEW session and
     * returns it. `before` is a message id: the copy stops right before it (a user message gives
     * "ask again from here"); without it the whole history is copied. The fork is a ROOT session
     * (no `parentID`, `fork.sessionID` = the original) and the only event is the durable
     * `session.forked`: there is NO `session.created`. A session with no messages and no `before`
     * throws `InvalidRequestError`; an unknown `before` throws `MessageNotFoundError`. VERIFIED by
     * the planner spike against opencode 2.0.32 (Windows 11, 21/10/2026).
     */
    fork(input: SessionForkInput): Promise<SessionInfo>;
    prompt(input: SessionPromptInput): Promise<SessionInboxUser>;
    /**
     * `POST /api/session/:id/command` (issue #33): runs a slash command. 204, empty body: unlike
     * `prompt` it returns nothing, and the turn arrives through the stream like any other (a
     * command ends in `session.prompt` with the template expanded, `core/src/session/command.ts`
     * at 843a6c51, read). `text` holds only the arguments. `delivery` defaults to `steer` here too,
     * so the controller always sends `queue`. An unknown name throws `CommandNotFoundError` (404,
     * `{ _tag, command, message }`), an unknown session `SessionNotFoundError` and a failing
     * template (a `!` shell line, MCP) `CommandExecutionError` (500). Read in the client types of
     * 2.0.32 and `protocol/src/groups/session.ts`. VERIFIED against a real opencode 2.0.32 (Windows
     * 11, 28/10/2026) only for the unknown name: the case "lists the project commands and refuses an
     * unknown one with CommandNotFoundError" of `realOpencode.test.ts` passed. The 204 and the
     * `CommandExecutionError` of a real command are UNVERIFIED (running one spends quota).
     */
    command(input: SessionCommandInput): Promise<void>;
    /**
     * `POST /api/session/:id/model` (issue #23): 204, empty body. The server DOES NOT validate: an
     * unknown model answers 204 and is stored; the next turn then fails BEFORE delivering the prompt
     * (`session.execution.failed`, `provider.no-route`), and that prompt stays in the inbox and is
     * redelivered with the next good run. So the host checks its catalog first. It deduplicates
     * (the same model again publishes nothing); otherwise it publishes the durable
     * `session.model.selected`, adds a `model-switched` message and bumps `time.updated`. The
     * model's `id` is the CATALOG id (`ModelInfo.id`). VERIFIED by the planner spike against
     * opencode 2.0.32 (Windows 11, 21/10/2026, node + `@opencode/client`).
     */
    switchModel(input: SessionSwitchModelInput): Promise<void>;
    /**
     * `POST /api/session/:id/agent` (issue #24): 204. Same lack of validation as `switchModel`
     * (an unknown agent fails the next turn with `Agent not found`), but it does NOT deduplicate:
     * it publishes `session.agent.selected` every time, and switching to or from `plan` queues a
     * synthetic reminder. So the host only calls it when the agent really changes. VERIFIED by the
     * same spike.
     */
    switchAgent(input: SessionSwitchAgentInput): Promise<void>;
    /**
     * `POST /api/session/:id/interrupt` (issue #16). Unlike `list`/`message.list`, the answer is
     * NOT wrapped in `{data}`: `{ interrupted }` comes bare (read in the client chunk and in
     * `packages/protocol/src/groups/session.ts@843a6c51`). VERIFIED against a real opencode 2.0.32
     * (Windows 11, 20/10/2026, opt-in `realOpencode.test.ts`): `OpenCode.log` showed `abort
     * requested for ses_... (interrupted: true)` followed by `turn finished: interrupted`, so the
     * bare body was read correctly. POSIX UNVERIFIED.
     */
    interrupt(input: SessionInterruptInput): Promise<SessionInterruptResponse>;
    /**
     * `POST /api/session/:id/compact` (issue #125): admits a manual compaction into the inbox and
     * answers with that item (its `id` is the `inputID` of the `session.compaction.*` events and
     * the id of the REST `compaction` message). The summary is made afterwards, so the progress
     * comes through the stream. Read in `client.d.ts` and `types.d.ts` of 2.0.32 and in the tag's
     * `solid-compaction.test.ts`; UNVERIFIED against a running server except through the
     * synthetic fixture (the opt-in `realOpencode.test.ts` does not call it).
     */
    compact(input: SessionCompactInput): Promise<SessionInboxCompaction>;
    /**
     * `GET /api/session/:id/diff?from=&to=&context=` (issue #31): the files changed in a RANGE OF
     * TURNS, not "the session". The answer is the bare `FileDiffInfo[]` (the client unwraps
     * `{data}`: `client.d.ts` of 2.0.32 types it `Promise<FileDiffInfo[]>`). Without `from` it is
     * the turn of the LAST user message; `from` is a user message whose turn is diffed and `to` a
     * later user message that extends the range; a non-user id is `InvalidRequestError`. Without
     * `context` every patch is the COMPLETE file (the host rebuilds the original from it); with
     * `context: 0` only the changed lines. A binary has `patch: ""` and zero counts. Paths are
     * relative to the git worktree root, not to the served folder. Outside a git repository the
     * answer is `[]`. READ in `packages/core/src/session/diff.ts` and `vcs/git.ts` at 843a6c51 and
     * in the client types; HYPOTHESIS for every behaviour listed except these, VERIFIED against a
     * real opencode 2.0.32 (Windows 11, 23/10/2026, no model turn) by the case "reads user messages
     * and diffs a session that changed nothing" of `realOpencode.test.ts`: a session with no changes
     * answers `[]` with and without `context` (even with no user message at all), an unknown or
     * inbox-only `from` throws `MessageNotFoundError` and an unknown session `SessionNotFoundError`.
     * No turn that edited files was observed.
     */
    diff(input: SessionDiffInput): Promise<FileDiffInfo[]>;
    /**
     * The revert of a session (issue #32). `stage` is `POST /api/session/:id/revert/stage` with
     * `{ messageID, files? }`: it moves the history boundary AND, unless `files: false`, puts back
     * on disk the files the agent touched after that message, answering the `SessionRevert`
     * (`messageID`, `files` = the diff the move made, empty outside a git repository). `files` is a
     * BOOLEAN in v2, not a list of paths as the issue text said (that is v1). Staging again moves
     * the boundary. `clear` is `DELETE /api/session/:id/revert` (rewrites the files from the saved
     * original and wakes the session, so a call right after it can be `SessionBusyError`) and
     * `commit` is `POST /api/session/:id/revert/commit` (deletes the history from the boundary,
     * the boundary message included; touches no file; irreversible). Both do nothing, with no
     * event, when no revert is staged. All three throw `SessionBusyError` while a turn runs;
     * `stage` also `MessageNotFoundError` and `UnknownError` (a failed snapshot).
     * Read in `protocol/src/groups/session.ts` and `core/src/session/revert.ts` @843a6c51 and in
     * the client types; observed against a real opencode 2.0.32 (Windows 11, 23/10/2026, a `shell`
     * message, no model) by the case "stages, clears and commits a revert on a shell message" of
     * `realOpencode.test.ts`, whose files list was always empty (no git repository snapshot).
     */
    revert: {
      stage(input: SessionRevertStageInput): Promise<SessionRevert>;
      clear(input: SessionRevertClearInput): Promise<void>;
      commit(input: SessionRevertCommitInput): Promise<void>;
    };
    /**
     * `GET /api/session/:sid/message/:mid` (issue #32): one message, to check that a revert starts
     * at a USER message before anything is rewritten on disk. An unknown id throws
     * `MessageNotFoundError`. Only the `type` is used here.
     */
    message: { get(input: SessionMessageGetInput): Promise<SessionMessageInfo> };
    /**
     * The inbox of a session (issue #188): durable work admitted but not delivered yet. `list` is
     * `GET /api/session/:id/inbox`, answers the bare `SessionInboxInfo[]` (the client unwraps
     * `{data}`) in enqueue order, and mixes `user`, `synthetic`, `compaction` and `move` items;
     * the host keeps only `user`. `cancel` is `DELETE /api/session/:id/inbox/:inboxID`: 204, and an
     * item that is no longer pending is a no-op (the handler swallows `InboxConflictError`).
     * `update` is `PATCH /api/session/:id/inbox/:inboxID` and changes ONLY `delivery` (the text
     * cannot be edited); "steering wakes session execution", and an item that is no longer pending
     * throws `ConflictError`. Read in `client.d.ts` and `types.d.ts` of 2.2.7 and in the handler of
     * the tag (`server/src/handlers/session.ts` L540-547). `list` and `cancel` (also a second
     * `cancel` of the same id, which resolves) were seen on an opencode 2.2.5 executable by the case
     * "lists and cancels an inbox item, pins and removes an instruction and exports a session" of
     * `realOpencode.test.ts` (12/11/2026, Windows 11); HYPOTHESIS for `update`, which that case
     * never calls on purpose (it would wake the model), and for everything on 2.2.7 itself.
     */
    inbox: {
      list(input: SessionInboxListInput): Promise<SessionInboxInfo[]>;
      cancel(input: SessionInboxCancelInput): Promise<void>;
      update(input: SessionInboxUpdateInput): Promise<void>;
    };
    form: {
      /** `POST /api/session/:sid/form/:fid/reply` (issue #44): 204, empty body. */
      reply(input: SessionFormReplyInput): Promise<void>;
      /**
       * `DELETE /api/session/:sid/form/:fid?message=` (issue #44): 204. Cancel is a DELETE, not a
       * POST (client chunk `shared-events-hqeq47hr.js` L584-590 of 2.0.32, read).
       */
      cancel(input: SessionFormCancelInput): Promise<void>;
    };
  };
  message: { list(input: MessageListInput): Promise<SessionMessagesResponse> };
  /**
   * `GET /api/plugin`: the plugins of the location, built-in ones included. It is empty until
   * opencode finishes loading them, which is the only use the controller gives it
   * (`waitForPlugins`).
   */
  plugin: { list(input?: PluginListInput): Promise<PluginListOutput> };
  /**
   * Catalog reads (issues #23/#24). All three answers are `{ location, data }` and the client does
   * NOT unwrap them (like `form.list`); in particular `model.default()` is `{ data: ModelInfo | null }`,
   * not a bare model. `model.list` only holds ENABLED models of AVAILABLE providers. VERIFIED by
   * the planner spike against opencode 2.0.32 (Windows 11, 21/10/2026).
   */
  model: {
    list(input?: ModelListInput): Promise<ModelListOutput>;
    default(input?: ModelDefaultInput): Promise<ModelDefaultOutput>;
  };
  provider: { list(input?: ProviderListInput): Promise<ProviderListOutput> };
  /**
   * The READS of the OpenCode Settings tab (issue #128, E10): `GET /api/integration[/:id]`. Both
   * answers are `{ location, data }` and the client does NOT unwrap them. `IntegrationInfo` carries
   * no secret (`{id, name, metadata?, methods, connections}`; a credential connection is only
   * `{id, label, method, status?}`), unlike `credential.list` and `provider.list`, which can hold
   * keys and are NOT part of this interface on purpose. The write side (connect, OAuth, remove)
   * is the `connect`, `credential` and cancel members declared below. Types read in `types.d.ts` of 2.0.32; shapes VERIFIED
   * by the planner spike against a real opencode 2.0.32 (Windows 11, 01/11/2026, 238 integrations).
   */
  integration: {
    list(input?: IntegrationListInput): Promise<IntegrationListOutput>;
    get(input: IntegrationGetInput): Promise<IntegrationGetOutput>;
    /**
     * The WRITES of the tab (issue #128, phase 2); all answer 204 with an empty body except
     * `oauth.connect` and `oauth.status`, which are `{ location, data }` and NOT unwrapped. `key`
     * (`POST /api/integration/:id/connect/key`) does not validate the key and accepts an EMPTY one
     * (the spike), so the caller refuses blank keys; `external` (`…/connect/external`) takes a
     * `methodID`. An unknown integration throws `IntegrationNotFoundError` (404); after `cancel`,
     * `status` throws `IntegrationAttemptNotFoundError` (404) and a second `cancel` does too; a
     * missing required form field is `InvalidRequestError` (400). `complete` without a `code` on an
     * `auto` attempt is a 500. Shapes read in `types.d.ts` of 2.0.32; status codes VERIFIED by the
     * planner spike against a real opencode 2.0.32 (Windows 11, 01/11/2026); `external`'s effect is
     * UNVERIFIED (never run against a real server).
     */
    connect: {
      key(input: IntegrationConnectKeyInput): Promise<void>;
      external(input: IntegrationConnectExternalInput): Promise<void>;
    };
    oauth: {
      connect(input: IntegrationOauthConnectInput): Promise<IntegrationOauthConnectOutput>;
      status(input: IntegrationOauthStatusInput): Promise<IntegrationOauthStatusOutput>;
      complete(input: IntegrationOauthCompleteInput): Promise<void>;
      cancel(input: IntegrationOauthCancelInput): Promise<void>;
    };
  };
  /**
   * `DELETE /api/credential/:id` (issue #128): 204, VERIFIED by the planner spike (Windows 11,
   * 01/11/2026). `credential.list` is NOT part of this interface on purpose: it carries the secrets
   * in the clear.
   */
  credential: { remove(input: CredentialRemoveInput): Promise<void> };
  /**
   * `GET /api/mcp` (servers with their status) and `GET /api/mcp/resource` (resources and
   * templates of all of them), both `{ location, data }` and NOT unwrapped. The spike saw
   * `mcp.list` answer `[]` for the first seconds of a server that has MCP servers configured; see
   * `serverConfig.ts`. The writes the Settings tab uses live under `experimental.mcp`.
   */
  mcp: {
    list(input?: McpListInput): Promise<McpListOutput>;
    resource: { catalog(input?: McpResourceCatalogInput): Promise<McpResourceCatalogOutput> };
  };
  /**
   * The methods of the `/api/experimental/*` routes, which `@opencode/client` 2.2 moved under
   * `client.experimental.*` (issue #191); the old names (`session.stats`, `mcp.connect`,
   * `mcp.disconnect`) stay as `@deprecated` aliases "removed in the next minor", and no lint rule
   * flags them, so this interface only declares the new ones. Paths and bodies did not change.
   * VERIFIED by reading `dist/promise/generated/client.d.ts` of `@opencode/client@2.2.7` and the
   * types of `ExperimentalSessionStatsInput` and `ExperimentalMcp{Connect,Disconnect}Input`;
   * `check-types` passes against that package, and the opt-in cases of `realOpencode.test.ts` that
   * call these methods passed against a 2.2.7 CLI (VERIFIED, Windows 11, 10/11/2026: "reads the
   * usage of a window across all projects and refuses an invalid timezone" and "registers the
   * integration of a remote MCP server and connects and disconnects a local one").
   */
  experimental: {
    /**
     * `PATCH /api/experimental/config` (issue #205): writes the supported fields of the GLOBAL
     * opencode.jsonc ("the highest-precedence global configuration document"); the Settings tab
     * sends only `{ shell }` (`null` removes the key). 204 with no body, and it answers BEFORE the
     * server reloads: a `config.get` right after it still returns the old value, and the reload
     * publishes `config.updated`. A patch that changes nothing is a 204 with NO `config.updated`.
     * The server does not validate the shell name; `{}` is a 400 `InvalidRequestError`. The old
     * `config.update` is a `@deprecated` alias and is not declared. VERIFIED against a real
     * opencode 2.2.7 (Windows 11, 11/11/2026, planner of #205, `OPENCODE_CONFIG_DIR` isolated,
     * `OPENCODE_FILEWATCHER_DISABLE=1`): 204 in 371 ms the first time, `config.updated` about 200 ms
     * after the PATCH, `config.get` converged in 173-575 ms, null on null emitted nothing, an
     * unknown name was written as is. No test of this repository runs this write against a real
     * server on purpose (it would write the developer's own opencode.jsonc).
     */
    config: { update(input: ExperimentalConfigUpdateInput): Promise<void> };
    session: {
      /**
       * `GET /api/experimental/session/stats` (issue #187, E9): cost, tokens and per-model usage of
       * a time window. The answer is the bare `SessionStatsInfo` (the client unwraps `{data}`).
       * `from` and `to` are epoch ms. Decision P3=2 of Sergio (07/11/2026): the host NEVER passes
       * `project`, so the answer covers EVERY project of the opencode database, and the view that
       * shows it says so. `tools: 'none'` skips the per-tool breakdown (it is one more `json_each`
       * on the server and nothing shows it); `timezone` only groups `activity`, which is not
       * shown, and an invalid one is a 400 `InvalidRequestError`. The route is EXPERIMENTAL: it
       * may change or vanish in another version. `cost` is `sum(cost ?? 0)`, so a provider that
       * reports no cost reads as 0. READ in `types.d.ts` and the client chunk of 2.0.32 and in
       * `core/src/session/stats.ts` @843a6c51. VERIFIED against a real server (Windows 11,
       * 07/11/2026): the opt-in case "reads the usage of a window across all projects and refuses
       * an invalid timezone" of `realOpencode.test.ts` passed, but against an opencode 2.2.5
       * executable, through the old `session.stats` name. The synthetic fixture answers the same
       * shape.
       */
      stats(input?: ExperimentalSessionStatsInput): Promise<SessionStatsInfo>;
      /**
       * `GET /api/experimental/session/:id/export[?sanitize=true]` (issue #188): the settled messages
       * and the row of a session as `SessionTransferData`. The host always passes `sanitize: false`
       * (decision P1): with `sanitize: true` the server redacts EVERY text (titles, user and
       * assistant text, reasoning, shell commands and output, file names, the directory) as
       * `[redacted:kind:id]` rather than only secrets, so it keeps no conversation
       * (`core/src/session/transfer.ts` of the v2.2.7 tag, read). Only messages already settled are
       * exported. An unknown session throws `SessionNotFoundError`. EXPERIMENTAL route. The answer
       * with and without `sanitize` was seen on an opencode 2.2.5 executable (the opt-in case "lists
       * and cancels an inbox item, pins and removes an instruction and exports a session" of
       * `realOpencode.test.ts`, 12/11/2026, Windows 11: the shell command came back as
       * `[redacted:…]` only with `sanitize: true`); UNVERIFIED on 2.2.7 itself.
       */
      export(input: ExperimentalSessionExportInput): Promise<SessionTransferData>;
      /**
       * The instructions pinned to a session (issue #188), `/api/experimental/session/:id/
       * instructions/entries[/:key]`. `list` answers the bare `InstructionEntryInfo[]` (the client
       * unwraps `{data}`); `put` creates or replaces an entry (204) and throws
       * `InstructionEntryValueTooLargeError` (413) above 256 KiB; `remove` deletes one (204). The
       * core paints each entry as `<context key="k">value</context>` in the system prompt and narrates
       * a change or a removal "at the next step boundary". Keys match `^[a-z0-9][a-z0-9._-]*$`.
       * Read in `types.d.ts` and `client.d.ts` of 2.2.7 and the tag. EXPERIMENTAL route. Seen on an
       * opencode 2.2.5 executable by the same opt-in case (12/11/2026, Windows 11): an empty list at
       * first, a string and a JSON object listed back with their values, an invalid key refused and
       * a `remove` of a key that is not there answering as success; UNVERIFIED on 2.2.7 itself, and
       * the 413 was never provoked.
       */
      instructions: {
        entry: {
          list(
            input: ExperimentalSessionInstructionsEntryListInput,
          ): Promise<InstructionEntryInfo[]>;
          put(input: ExperimentalSessionInstructionsEntryPutInput): Promise<void>;
          remove(input: ExperimentalSessionInstructionsEntryRemoveInput): Promise<void>;
        };
      };
    };
    /**
     * The two writes the Settings tab uses (issue #186, PR2), `POST
     * /api/experimental/mcp/:server/connect` and `.../disconnect`. Both answer 204 with no body and
     * declare 400, 401 and 404 (`McpServerNotFoundError { server, message }`); the tab never calls
     * the add and remove routes. They act on the RUNNING server only: connect overrides a disabled
     * configuration "until restart" and disconnect removes the tools "until reconnected"
     * (descriptions of `protocol/src/groups/mcp.ts` at the v2.0.32 tag, read), so nothing persists
     * in `opencode.json`. VERIFIED, through the OLD name `mcp.connect`, that the 204 of connect
     * arrives AFTER the handshake of a LOCAL (stdio) server: the case "registers the integration
     * of a remote MCP server and connects and disconnects a local one" of `realOpencode.test.ts`
     * printed `mcp.connect: connected at return: true` (read right after the call returned;
     * Windows 11, 10/11/2026, against an opencode 2.2.5 executable). VERIFIED under the new name
     * `experimental.mcp.connect` against opencode 2.2.7 (Windows 11, 10/11/2026): the same case
     * printed `mcp.connect: connected at return: true`.
     * HYPOTHESIS for a remote server, whose handshake may take longer.
     */
    mcp: {
      connect(input: ExperimentalMcpConnectInput): Promise<void>;
      disconnect(input: ExperimentalMcpDisconnectInput): Promise<void>;
    };
  };
  /**
   * The reads of the shell row (issue #205): `GET /api/config` (the config documents and
   * directories, highest precedence LAST in the global group) and `GET /api/config/shell` (the
   * shells of this machine). Unlike the catalog reads, BOTH answers are bare arrays, not
   * `{ location, data }`. VERIFIED against a real opencode 2.2.7 (Windows 11, 11/11/2026, planner
   * of #205): `config.get()` gave `[document <global>/opencode.jsonc, directory <global dir>, ...]`
   * and `config.shells()` gave `{path, name, acceptable}` entries for powershell and cmd. The
   * `info` of a document can hold provider keys and MCP headers: the host reads ONLY `info.shell`.
   * `client.config.update` is not declared (deprecated alias of `experimental.config.update`).
   */
  config: {
    get(input?: ConfigGetInput): Promise<ConfigGetOutput>;
    shells(): Promise<ConfigShellsOutput>;
  };
  agent: { list(input?: AgentListInput): Promise<AgentListOutput> };
  /**
   * `GET /api/command` (issue #33): the slash commands (built-in `init` and `review`, the project's
   * and the user's command files, one per MCP prompt). The answer is `{ location, data }` and the
   * client does NOT unwrap it, like the other catalog reads. Each entry is only `{ name,
   * description? }`. VERIFIED against a real opencode 2.0.32 (Windows 11, 28/10/2026): the case
   * "lists the project commands and refuses an unknown one with CommandNotFoundError" of
   * `realOpencode.test.ts` passed, so `init`, `review` and a `.opencode/command/hello.md` file are
   * listed with their descriptions. GOTCHA from the same run (it printed `command.list: first
   * answer empty: true`): the FIRST call on a server that has just started answers `data: []`
   * while the location loads, and the next one the full list, so an empty list is not proof that
   * the server has no commands.
   */
  command: { list(input?: CommandListInput): Promise<CommandListOutput> };
  /**
   * File search of the @ mentions (issue #28). `find` is `GET /api/fs/find` (the `/find/file` of
   * the issue text is v1); the answer is `{location, data}` UNWRAPPED, `data` holding
   * `{path, type}` entries. `signal` aborts the request (a newer keystroke supersedes it).
   * VERIFIED by the planner spike against a real opencode 2.0.32 (Windows 11, 22/10/2026, `fetch`
   * with Basic auth and `x-opencode-directory`): the match is a case-insensitive fuzzy one
   * (`promptinput` found `webview-ui/src/chat/PromptInput.tsx`), git-ignored paths are left out,
   * an EMPTY query answers `data: []`, files come with `/` but directories end in `\` on Windows
   * (mixed separators), and the first call took 1313 ms (ripgrep scan) and the next ones 2-9 ms.
   * POSIX (another search backend) UNVERIFIED: the host normalises every path it gets.
   */
  file: {
    find(
      input: FileFindInput,
      options?: { readonly signal?: AbortSignal },
    ): Promise<FileFindOutput>;
  };
  /** Pending requests of the whole location: both lists return `{location, data}` UNWRAPPED. */
  form: { list(input?: FormListInput): Promise<FormListOutput> };
  permission: {
    /** `POST /api/session/:sid/permission/:rid/reply` (issue #18): 204, empty body. */
    reply(input: PermissionReplyInput): Promise<void>;
    request: {
      /** `GET /api/permission/request`: every pending request of the location, all sessions. */
      list(input?: PermissionRequestListInput): Promise<PermissionRequestListOutput>;
    };
    saved: {
      /** `GET /api/permission/saved`: the rules "Always" stored for the project (`.data` unwrapped). */
      list(input?: PermissionSavedListInput): Promise<PermissionSavedInfo[]>;
      /** `DELETE /api/permission/saved/:id`: revokes one stored rule. */
      remove(input: PermissionSavedRemoveInput): Promise<void>;
    };
  };
}

/**
 * Builds the client for a running server: Basic auth (fixed user `opencode`) and the workspace
 * folder in `x-opencode-directory`, URL-encoded because the server decodes it with
 * `decodeURIComponent` (`location.ts:71-79@v2.0.32`, read).
 *
 * VERIFIED against a real opencode 2.0.32 (Windows 11, 2026-10-20, planner spike): that header
 * alone made `POST /api/session` create the session in the folder, and the encoded Windows path
 * (`C:\...`) was accepted. POSIX paths are UNVERIFIED. The password only travels in the header.
 */
export function createOpencodeClient(server: RunningServerInfo): ChatApi {
  return OpenCode.make({
    baseUrl: server.url,
    headers: {
      Authorization: basicAuthHeader(server.password),
      'x-opencode-directory': encodeURIComponent(server.folder),
    },
  });
}
