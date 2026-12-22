// Protects against the controller's coordination rules breaking: a webview that gets no state
// after `ready`, a prompt that fails silently, a stale snapshot overwriting a newer one, a
// forgotten-session loop, the stream surviving a server stop, and any error text leaking the
// server URL or password to the webview (architecture rule 1). Phase 2 adds: an abort that does
// not use `resume` and heals a stale "busy" with a resync, editor failures that become notices
// instead of unhandled rejections, and attachments restricted to what the picker emitted (the
// webview is untrusted and the server would read any `file://`).
//
// Phase 3 adds: permission replies (the `requestID`, and a `message` only for a non-blank reject),
// form replies and cancels with the exact arguments, a stale request (already answered by someone
// else) that resyncs while an invalid answer does not, the snapshot's `requests` read from the
// LOCATION lists (not from the open session), requests of other sessions reaching both the webview
// and the attention feature, the cure for an interrupt that deletes a pending permission without
// an event, the saved-permissions manager, `focusRequest`, the restart/log commands, the
// reconnecting banner during a scheduled restart, the session remembered per folder, and that the
// log never carries the resources of a permission nor the text of an answer.
//
// E4-session-management (issue #20), at the end of the file: the paged session list (first page
// input, cursor-only "more", the cursor never reaching the webview, `hasMore` from the page size),
// rename (trim, a blank title never reaches the server), delete (the user is asked first, with the
// title and running flag read from the server), the open session being deleted (forgotten with its
// memory, a notice only when the delete was not ours, its pending requests dropped) and the lazy
// "New session".
//
// Provenance of the data: a FAKE `ChatApi` with hand-made JSON shaped like the REST answers a
// real opencode 2.0.32 gave the planner (2026-10-20, Windows 11); the permission and form shapes
// come from the TYPES only. These tests confirm the controller's logic, not the contract with the
// server; the wiring with the real client over HTTP is covered by `chatController.e2e.test.ts`
// against a synthetic server.
import type {
  AgentInfo,
  CommandInfo,
  FileDiffInfo,
  FileFindInput,
  FileFindOutput,
  FormInfo,
  FormListOutput,
  ModelInfo,
  PermissionRequest,
  PermissionSavedInfo,
  PluginInfo,
  ProviderInfo,
  SessionDiffInput,
  SessionInboxCompaction,
  SessionInfo,
  SessionListInput,
  SessionMessageInfo,
  SessionRevert,
  SessionsResponse,
  V2Event,
} from '@opencode/client';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Catalog, ModelRef } from '../shared/model';
import type { ConnectionState, HostToWebview, Snapshot, WebviewToHost } from '../shared/protocol';
import type { AttachmentRef, PromptFileRef } from '../shared/protocol';
import { MAX_SESSION_TITLE_LENGTH } from '../shared/protocol';
import {
  ChatController,
  FILE_SEARCH_LIMIT,
  FOCUS_REQUEST_TTL_MS,
  OFFERED_URIS_MAX,
  type ChatControllerDeps,
  type EditorActions,
  type EditorContext,
  type SavedPermission,
  type SessionListEvent,
  type SessionListPage,
  type SessionListSink,
} from './chatController';
import type { DroppedFiles } from './chatController';
import type { EventStreamOptions } from './eventStream';
import type { ModsChat, ModsSink, ModsState } from './modEvents';
import type { ChatApi } from './opencodeClient';
import type { PendingSummary } from './pendingRequests';
import type { ServerConfigSink } from './serverConfig';
import type { ServerState } from './serverManager';
import { onePane } from './test-fixtures/onePane';
import { useEnglish, useSpanish } from './test-fixtures/spanishCatalog';

const SERVER = {
  url: 'http://127.0.0.1:43211',
  password: 'pw-secret-1',
  version: '2.0.32',
  folder: 'C:\\work',
  binaryPath: 'opencode.exe',
  pid: 1,
  source: 'spawned' as const,
};
const RUNNING: ServerState = { kind: 'running', server: SERVER };

const wire = <T>(json: string): T => JSON.parse(json) as T;

/** A minimal REST session with the given id, in the shape of a real `session.list` row. */
const sessionInfo = (id: string): SessionInfo =>
  wire<SessionInfo>(
    `{"id":"${id}","projectID":"p","cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1,"updated":2},"location":{"directory":"C:\\\\work"}}`,
  );

/** What `plugin.list` answers once opencode has loaded; the host only looks at the length. */
const LOADED_PLUGIN: PluginInfo = {
  id: 'fake',
  source: { type: 'builtin' },
  features: {},
  state: { status: 'active' },
};

type FakeOptions = Partial<{
  sessions: string[];
  messages: SessionMessageInfo[];
  listImpl: (input?: SessionListInput) => Promise<SessionsResponse>;
  /** Titles `session.get` answers with, by session id (the default row has none). */
  titles: Record<string, string>;
  /** Rejects `session.get` / `session.update` / `session.remove` with this server error body. */
  getError: object;
  updateError: object;
  sessionRemoveError: object;
  /** Replaces `session.remove`; a test uses it to publish the event BEFORE the answer, as the server does. */
  removeImpl: (input: { sessionID: string }) => Promise<void>;
  /** Rows `session.list({ parentID })` answers with (issue #21). */
  children: SessionInfo[];
  /** Rejects the children read of the lineage (`session.list({ parentID })`) with this body. */
  childrenError: object;
  /** Replaces `session.get` entirely (issue #21: rows with `parentID` / `fork`, or failures). */
  getImpl: (sessionID: string) => Promise<SessionInfo>;
  /** Replaces `session.fork` (issue #21). */
  forkImpl: (input: { sessionID: string; before?: string }) => Promise<SessionInfo>;
  messageListImpl: () => Promise<{ data: SessionMessageInfo[]; cursor: object }>;
  /**
   * User messages `message.list({ type: 'user' })` answers with, oldest first (issue #31); the
   * "Changed files" range is read with that filter, which the default `messages` do not model.
   */
  userMessages: SessionMessageInfo[];
  /** Replaces `session.diff` (issue #31); receives the input of the call. */
  diffImpl: (input: SessionDiffInput) => Promise<FileDiffInfo[]>;
  /** `subpath` `session.get` adds to every row (issue #31). */
  subpath: string;
  promptImpl: () => Promise<unknown>;
  active: Record<string, { type: 'running' }>;
  interruptImpl: () => Promise<{ interrupted: boolean }>;
  /** Rejects `session.compact` with this server error body (issue #125). */
  compactError: object;
  permissions: PermissionRequest[];
  forms: FormInfo[];
  saved: PermissionSavedInfo[];
  /** Rejects the next permission/form reply or cancel with this server error body. */
  replyError: object;
  removeError: object;
  /** Models `model.list` answers with (default: {@link DEFAULT_MODELS}); `model.default` is the first. */
  models: ModelInfo[];
  /** Replaces what `model.default` answers with; `null` is the server's "no model". */
  defaultModelInfo: ModelInfo | null;
  /** Agents `agent.list` answers with (default: {@link DEFAULT_AGENTS}). */
  agents: AgentInfo[];
  /** Rejects `model.list` (the catalog load) with this server error body. */
  catalogError: object;
  /** Commands `command.list` answers with (default: {@link DEFAULT_COMMANDS}); issue #33. */
  commands: CommandInfo[];
  /** Rejects `command.list` with this body; the rest of the catalog still loads (issue #33). */
  commandListError: object;
  /** Makes `form.list` reject with this body (a pane read of the snapshot failing). */
  formListError: object;
  /** Rejects `session.command` with this server error body (issue #33). */
  commandError: object;
  /** `agent` / `model` fields `session.get` adds to every row (issues #23/#24). */
  sessionSelection: {
    agent?: string;
    model?: { id: string; providerID: string; variant?: string };
  };
  /** Rejects `switchAgent` / `switchModel` with this server error body. */
  switchError: object;
  /**
   * Issue #32. `rowRevert` is the `revert` every session row (`session.list` and `session.get`)
   * carries; `stageImpl` replaces `session.revert.stage`; `revertError` rejects stage, clear and
   * commit with this server error body; `messageTypes` are the `type` `session.message.get` answers
   * by id (default `user`; an id mapped to `unknown` rejects `MessageNotFoundError`).
   */
  rowRevert: SessionRevert;
  stageImpl: (input: { sessionID: string; messageID: string }) => Promise<SessionRevert>;
  revertError: object;
  messageTypes: Record<string, string>;
  /** Replaces `session.revert.clear` / `commit`, to hold them while a test runs something else. */
  clearImpl: () => Promise<void>;
  /** Replaces `file.find` (issue #28); receives the input and the abort signal of the call. */
  findImpl: (
    input: FileFindInput,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<FileFindOutput>;
}>;

/** A catalog model in the shape of a real `ModelInfo` (fields trimmed to what the mapping reads). */
const modelInfo = (id: string, name: string, cost = 0): ModelInfo =>
  wire<ModelInfo>(
    JSON.stringify({
      id,
      modelID: id,
      providerID: 'opencode',
      name,
      capabilities: { tools: true, input: [], output: [] },
      variants: [{ id: 'low' }, { id: 'high' }],
      time: { released: 1 },
      cost: [{ input: cost, output: cost, cache: { read: 0, write: 0 } }],
      status: 'active',
      enabled: true,
      limit: { context: 200000, output: 32000 },
    }),
  );

/** Two free models; the first is the server default. */
const DEFAULT_MODELS: ModelInfo[] = [
  modelInfo('big-pickle', 'Big Pickle'),
  modelInfo('glm-5.3-flash-free', 'GLM-5.3-Flash Free'),
];

const PROVIDER = wire<ProviderInfo>(
  '{"id":"opencode","name":"OpenCode","activation":"auto","package":"x"}',
);

/** What a real server lists: build (default, first), a subagent, a hidden agent and plan. */
const DEFAULT_AGENTS: AgentInfo[] = [
  'build:primary:false',
  'general:subagent:false',
  'title:primary:true',
  'plan:primary:false',
].map((spec) => {
  const [id = '', mode = '', hidden = ''] = spec.split(':');
  return wire<AgentInfo>(
    `{"id":"${id}","name":"${id}","mode":"${mode}","hidden":${hidden},"request":{},"permissions":[]}`,
  );
});

const LOCATION = wire<FormListOutput['location']>('{"directory":"C:\\\\work"}');

/**
 * The commands of a default fake server (issue #33): the two built-ins with their descriptions as
 * the tag v2.0.32 source has them, plus a project command with a sub-folder name. SYNTHETIC.
 */
const DEFAULT_COMMANDS: CommandInfo[] = [
  { name: 'init', description: 'guided AGENTS.md setup' },
  { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
  { name: 'docs/hello' },
];

/** A pending permission as `permission.request.list` and the event carry it. */
const permissionRequest = (id: string, sessionID = 'ses_old'): PermissionRequest =>
  wire<PermissionRequest>(
    JSON.stringify({
      id,
      sessionID,
      action: 'read',
      resources: ['SECRET-RESOURCE-.env'],
      save: ['*'],
    }),
  );

/** A pending question form as `form.list` and `form.created` carry it. */
const questionForm = (id: string, sessionID = 'ses_old'): FormInfo =>
  wire<FormInfo>(
    JSON.stringify({
      id,
      sessionID,
      title: 'Questions',
      metadata: { kind: 'question' },
      fields: [{ key: 'q0', type: 'string', title: 'Color', options: [], custom: true }],
    }),
  );

/**
 * A fake client recording its calls; every method has a harmless default (the `experimental`
 * stubs, which the controller never calls, `experimental.session.stats` answering an empty window
 * only so the type is whole, and `session.inbox`, which lists nothing and is not recorded in
 * `calls` so the read counts of the snapshot tests stay as they were). Issue #188, phase 2: its
 * `experimental.session.export` and `instructions.entry.*` reject, so the instruction read of every
 * snapshot fails quietly (no list in the snapshot) and these older cases see nothing new.
 */
function fakeApi(options: FakeOptions = {}) {
  const calls: string[] = [];
  const prompts: Array<{
    sessionID: string;
    text: string;
    delivery?: string;
    files?: ReadonlyArray<{ uri: string; name?: string }>;
  }> = [];
  const commandRuns: Array<{
    sessionID: string;
    name: string;
    text: string;
    delivery?: string | null;
    files?: ReadonlyArray<{ uri: string; name?: string; mention?: object }>;
  }> = [];
  const interrupts: unknown[] = [];
  const compacts: unknown[] = [];
  const permissionReplies: unknown[] = [];
  const formReplies: unknown[] = [];
  const formCancels: unknown[] = [];
  const removed: string[] = [];
  const listInputs: Array<SessionListInput | undefined> = [];
  const childListInputs: Array<SessionListInput | undefined> = [];
  const forks: Array<{ sessionID: string; before?: string }> = [];
  const updates: unknown[] = [];
  const sessionRemoves: unknown[] = [];
  const creates: unknown[] = [];
  const switches: string[] = [];
  const finds: FileFindInput[] = [];
  const diffInputs: SessionDiffInput[] = [];
  const reverts: string[] = [];
  /** Rejects like the real client: with the server's error BODY, an object, not an Error. */
  const failWith = (body: object): Promise<never> =>
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    Promise.reject(body);
  const api: ChatApi = {
    event: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }),
      }),
    },
    session: {
      list: (input) => {
        // Issue #21: the children read of the lineage is its own call, kept out of `session.list`
        // so the tests that count snapshots by counting root reads keep meaning one per resync.
        if (typeof input?.parentID === 'string') {
          calls.push('session.list.children');
          childListInputs.push(input);
          if (options.childrenError !== undefined) return failWith(options.childrenError);
          return Promise.resolve({ data: options.children ?? [], cursor: {} });
        }
        calls.push('session.list');
        listInputs.push(input);
        return (
          options.listImpl ??
          (() =>
            Promise.resolve({
              data: (options.sessions ?? []).map((id) => ({
                ...sessionInfo(id),
                ...(options.rowRevert === undefined ? {} : { revert: options.rowRevert }),
              })),
              cursor: {},
            }))
        )(input);
      },
      active: () => {
        calls.push('session.active');
        return Promise.resolve(options.active ?? {});
      },
      create: (input) => {
        calls.push('session.create');
        creates.push(input);
        return Promise.resolve(sessionInfo('ses_new'));
      },
      get: ({ sessionID }) => {
        calls.push('session.get');
        if (options.getImpl !== undefined) return options.getImpl(sessionID);
        if (options.getError !== undefined) return failWith(options.getError);
        const title = options.titles?.[sessionID];
        const stored = options.sessionSelection ?? {};
        return Promise.resolve({
          ...sessionInfo(sessionID),
          ...(title === undefined ? {} : { title }),
          ...(options.subpath === undefined ? {} : { subpath: options.subpath }),
          ...(options.rowRevert === undefined ? {} : { revert: options.rowRevert }),
          ...stored,
        });
      },
      revert: {
        stage: (input) => {
          calls.push('session.revert.stage');
          reverts.push(`stage ${input.messageID}`);
          if (options.revertError !== undefined) return failWith(options.revertError);
          return (
            options.stageImpl ?? ((i) => Promise.resolve({ messageID: i.messageID, files: [] }))
          )(input);
        },
        clear: () => {
          calls.push('session.revert.clear');
          reverts.push('clear');
          if (options.revertError !== undefined) return failWith(options.revertError);
          return (options.clearImpl ?? (() => Promise.resolve()))();
        },
        commit: () => {
          calls.push('session.revert.commit');
          reverts.push('commit');
          if (options.revertError !== undefined) return failWith(options.revertError);
          return Promise.resolve();
        },
      },
      // Issue #188: an empty inbox, NOT recorded in `calls` (the tests that count the reads of a
      // snapshot would change); the cases of the inbox live in `chatController.panel.test.ts`.
      inbox: {
        list: () => Promise.resolve([]),
        cancel: () => Promise.resolve(),
        update: () => Promise.resolve(),
      },
      message: {
        get: ({ sessionID, messageID }) => {
          calls.push('session.message.get');
          const type = options.messageTypes?.[messageID] ?? 'user';
          if (type === 'unknown') {
            return failWith({ _tag: 'MessageNotFoundError', sessionID, messageID });
          }
          return Promise.resolve({ id: messageID, type } as unknown as SessionMessageInfo);
        },
      },
      diff: (input) => {
        calls.push('session.diff');
        diffInputs.push(input);
        return (options.diffImpl ?? (() => Promise.resolve([])))(input);
      },
      switchAgent: (input) => {
        calls.push('session.switchAgent');
        switches.push(`agent:${input.agent}`);
        return options.switchError === undefined
          ? Promise.resolve()
          : failWith(options.switchError);
      },
      switchModel: (input) => {
        calls.push('session.switchModel');
        switches.push(
          `model:${input.model.providerID}/${input.model.id}${input.model.variant === undefined ? '' : `@${input.model.variant}`}`,
        );
        return options.switchError === undefined
          ? Promise.resolve()
          : failWith(options.switchError);
      },
      update: (input) => {
        calls.push('session.update');
        updates.push(input);
        return options.updateError === undefined
          ? Promise.resolve()
          : failWith(options.updateError);
      },
      remove: (input) => {
        calls.push('session.remove');
        sessionRemoves.push(input);
        if (options.removeImpl !== undefined) return options.removeImpl(input);
        return options.sessionRemoveError === undefined
          ? Promise.resolve()
          : failWith(options.sessionRemoveError);
      },
      fork: (input) => {
        calls.push('session.fork');
        forks.push(input);
        return (options.forkImpl ?? ((i) => Promise.resolve(sessionInfo(`${i.sessionID}_fork`))))(
          input,
        );
      },
      prompt: (input) => {
        calls.push('session.prompt');
        prompts.push({
          sessionID: input.sessionID,
          text: input.text,
          ...(input.delivery ? { delivery: input.delivery } : {}),
          ...(input.files ? { files: input.files } : {}),
        });
        return (options.promptImpl ?? (() => Promise.resolve({ id: 'msg_in' })))() as ReturnType<
          ChatApi['session']['prompt']
        >;
      },
      command: (input) => {
        calls.push('session.command');
        commandRuns.push({
          sessionID: input.sessionID,
          name: input.name,
          text: input.text,
          ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
          ...(input.files ? { files: input.files } : {}),
        });
        return options.commandError === undefined
          ? Promise.resolve()
          : failWith(options.commandError);
      },
      interrupt: (input) => {
        calls.push('session.interrupt');
        interrupts.push(input);
        return (options.interruptImpl ?? (() => Promise.resolve({ interrupted: true })))();
      },
      compact: (input) => {
        calls.push('session.compact');
        compacts.push(input);
        return options.compactError === undefined
          ? Promise.resolve(
              wire<SessionInboxCompaction>(
                `{"id":"msg_cmp","sessionID":"${input.sessionID}","time":{"created":1},"type":"compaction","payload":{},"delivery":"queue"}`,
              ),
            )
          : failWith(options.compactError);
      },
      form: {
        reply: (input) => {
          calls.push('session.form.reply');
          formReplies.push(input);
          return options.replyError === undefined
            ? Promise.resolve()
            : failWith(options.replyError);
        },
        cancel: (input) => {
          calls.push('session.form.cancel');
          formCancels.push(input);
          return options.replyError === undefined
            ? Promise.resolve()
            : failWith(options.replyError);
        },
      },
    },
    message: {
      list: (input) => {
        if (input.type === 'user') {
          // The range read of the "Changed files" list (issue #31), kept out of `message.list`
          // so the snapshot tests that count history reads keep their meaning.
          calls.push('message.list.user');
          const users = options.userMessages ?? [];
          const ordered = input.order === 'desc' ? [...users].reverse() : users;
          return Promise.resolve({
            data: ordered.slice(0, input.limit ?? ordered.length),
            cursor: {},
          });
        }
        calls.push('message.list');
        return (
          options.messageListImpl ??
          (() => Promise.resolve({ data: options.messages ?? [], cursor: {} }))
        )();
      },
    },
    // Loaded from the start: only the describe "a catalog that is still loading" makes it empty.
    plugin: { list: () => Promise.resolve({ location: LOCATION, data: [LOADED_PLUGIN] }) },
    model: {
      list: () => {
        calls.push('model.list');
        if (options.catalogError !== undefined) return failWith(options.catalogError);
        return Promise.resolve({ location: LOCATION, data: options.models ?? DEFAULT_MODELS });
      },
      default: () => {
        calls.push('model.default');
        return Promise.resolve({
          location: LOCATION,
          data:
            options.defaultModelInfo === undefined
              ? (DEFAULT_MODELS[0] ?? null)
              : options.defaultModelInfo,
        });
      },
    },
    provider: {
      list: () => {
        calls.push('provider.list');
        return Promise.resolve({ location: LOCATION, data: [PROVIDER] });
      },
    },
    // Issue #128: the reads of the settings tab. The controller never calls them itself (only the
    // optional `serverConfig` sink does), so a call recorded here means a regression.
    integration: {
      list: () => {
        calls.push('integration.list');
        return Promise.resolve({ location: LOCATION, data: [] });
      },
      get: () => Promise.reject(new Error('integration.get is not used by the controller')),
      connect: {
        key: () => Promise.reject(new Error('integration.connect is not used by the controller')),
        external: () =>
          Promise.reject(new Error('integration.connect is not used by the controller')),
      },
      oauth: {
        connect: () => Promise.reject(new Error('integration.oauth is not used by the controller')),
        status: () => Promise.reject(new Error('integration.oauth is not used by the controller')),
        complete: () =>
          Promise.reject(new Error('integration.oauth is not used by the controller')),
        cancel: () => Promise.reject(new Error('integration.oauth is not used by the controller')),
      },
    },
    credential: {
      remove: () => Promise.reject(new Error('credential.remove is not used by the controller')),
    },
    mcp: {
      list: () => {
        calls.push('mcp.list');
        return Promise.resolve({ location: LOCATION, data: [] });
      },
      resource: {
        catalog: () => {
          calls.push('mcp.resource.catalog');
          return Promise.resolve({ location: LOCATION, data: { resources: [], templates: [] } });
        },
      },
    },
    // The controller never reads usage nor writes MCP or config state; these stubs only keep
    // `ChatApi` whole.
    config: {
      get: () => Promise.reject(new Error('config.get is not used by the controller')),
      shells: () => Promise.reject(new Error('config.shells is not used by the controller')),
    },
    experimental: {
      config: {
        update: () =>
          Promise.reject(new Error('experimental.config.update is not used by the controller')),
      },
      session: {
        stats: () =>
          Promise.resolve({
            range: { from: 0, to: 1 },
            sessions: 0,
            subagents: 0,
            prompts: 0,
            steps: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            tools: { mode: 'none' },
            activeDays: 0,
            streak: 0,
            activity: [],
            models: [],
          }),
        // Issue #188: the controller reads the instructions with every snapshot; this stub makes
        // that read fail (a debug line, no list in the snapshot) so the older cases stay unchanged.
        // The cases that drive instructions and export are in `chatController.panel.test.ts`.
        export: () =>
          Promise.reject(new Error('experimental.session.export is not used by these cases')),
        instructions: {
          entry: {
            list: () => Promise.reject(new Error('instructions are not used by these cases')),
            put: () => Promise.reject(new Error('instructions are not used by these cases')),
            remove: () => Promise.reject(new Error('instructions are not used by these cases')),
          },
        },
      },
      mcp: {
        connect: () =>
          Promise.reject(new Error('experimental.mcp.connect is not used by the controller')),
        disconnect: () =>
          Promise.reject(new Error('experimental.mcp.disconnect is not used by the controller')),
      },
    },
    agent: {
      list: () => {
        calls.push('agent.list');
        return Promise.resolve({ location: LOCATION, data: options.agents ?? DEFAULT_AGENTS });
      },
    },
    command: {
      list: () => {
        calls.push('command.list');
        if (options.commandListError !== undefined) return failWith(options.commandListError);
        return Promise.resolve({ location: LOCATION, data: options.commands ?? DEFAULT_COMMANDS });
      },
    },
    file: {
      find: (input, requestOptions) => {
        calls.push('file.find');
        finds.push(input);
        return (options.findImpl ?? (() => Promise.resolve({ location: LOCATION, data: [] })))(
          input,
          requestOptions,
        );
      },
    },
    form: {
      list: () => {
        calls.push('form.list');
        if (options.formListError !== undefined) return failWith(options.formListError);
        return Promise.resolve({ location: LOCATION, data: options.forms ?? [] });
      },
    },
    permission: {
      reply: (input) => {
        calls.push('permission.reply');
        permissionReplies.push(input);
        return options.replyError === undefined ? Promise.resolve() : failWith(options.replyError);
      },
      request: {
        list: () => {
          calls.push('permission.request.list');
          return Promise.resolve({ location: LOCATION, data: options.permissions ?? [] });
        },
      },
      saved: {
        list: () => {
          calls.push('permission.saved.list');
          return Promise.resolve(options.saved ?? []);
        },
        remove: ({ id }) => {
          calls.push('permission.saved.remove');
          if (options.removeError !== undefined) return failWith(options.removeError);
          removed.push(id);
          return Promise.resolve();
        },
      },
    },
  };
  return {
    api,
    calls,
    prompts,
    commandRuns,
    interrupts,
    compacts,
    permissionReplies,
    formReplies,
    formCancels,
    removed,
    listInputs,
    childListInputs,
    forks,
    updates,
    sessionRemoves,
    creates,
    switches,
    finds,
    diffInputs,
    reverts,
  };
}

/**
 * A fake {@link EditorActions} that records its calls as `name(args)` strings. `failWith` makes
 * every method reject with that error; `picked` is what the file picker returns and `context` what
 * the editor-context button gets.
 */
function fakeEditor(
  options: {
    failWith?: Error;
    picked?: AttachmentRef[];
    context?: EditorContext;
    diffOutcome?: 'diff' | 'file';
    dropped?: DroppedFiles;
  } = {},
) {
  const calls: unknown[][] = [];
  const run = (name: string, ...args: unknown[]): Promise<void> => {
    calls.push([name, ...args]);
    return options.failWith === undefined ? Promise.resolve() : Promise.reject(options.failWith);
  };
  const editor: EditorActions = {
    open: (path, line, column, folder) => run('open', path, line, column, folder),
    editorContext: (folder, contextOptions) => {
      // Options are recorded only when given, so the older cases keep `['editorContext', folder]`.
      calls.push(
        contextOptions === undefined
          ? ['editorContext', folder]
          : ['editorContext', folder, contextOptions],
      );
      if (options.failWith !== undefined) return Promise.reject(options.failWith);
      return Promise.resolve(options.context ?? { refs: [], ranged: 0, unsaved: false });
    },
    insert: (text) => run('insert', text),
    newFile: (text, language) => run('newFile', text, language),
    copy: (text) => run('copy', text),
    pickFiles: (kind) => {
      calls.push(['pickFiles', kind]);
      return options.failWith === undefined
        ? Promise.resolve(options.picked ?? [])
        : Promise.reject(options.failWith);
    },
    droppedFiles: (folder, uris) => {
      calls.push(['droppedFiles', folder, uris]);
      if (options.failWith !== undefined) return Promise.reject(options.failWith);
      return Promise.resolve(
        options.dropped ?? {
          refs: [],
          skipped: { folders: 0, outside: 0, remote: 0, missing: 0 },
        },
      );
    },
    openDiff: (target) => {
      calls.push(['openDiff', target]);
      return options.failWith === undefined
        ? Promise.resolve(options.diffOutcome ?? 'diff')
        : Promise.reject(options.failWith);
    },
  };
  return { editor, calls };
}

/**
 * Builds a controller with a fake api, a fake stream runner, a recording memory and recording
 * fakes for the attention feature, the saved-permissions picker and the server commands.
 * `remembered` is the session remembered for the folder of `SERVER` (`C:\work`). The eighth
 * argument is the optional `deps.serverConfig` sink (issue #128), the ninth the optional
 * `deps.mods` sink (E10-mods, phase 3).
 */
function setup(
  api: ChatApi,
  remembered?: string,
  editor: EditorActions = fakeEditor().editor,
  picker: (items: SavedPermission[]) => Promise<string[]> = () => Promise.resolve([]),
  confirmDelete: (info: { title: string; running: boolean }) => Promise<boolean> = () =>
    Promise.resolve(true),
  confirmRevertDiscard: () => Promise<boolean> = () => Promise.resolve(true),
  sessionList?: SessionListSink,
  serverConfig?: ServerConfigSink,
  mods?: ModsSink,
) {
  const confirmations: Array<{ title: string; running: boolean }> = [];
  let discardAsked = 0;
  const posted: HostToWebview[] = [];
  /** Whether the chat view can take a post; a test sets `ready` false to model a hidden view. */
  const view = { ready: true };
  const logs: string[] = [];
  const memoryWrites: Array<{ folder: string; id: string | undefined }> = [];
  const stored = new Map<string, string>();
  if (remembered !== undefined) stored.set(SERVER.folder, remembered);
  const attentionCalls: Array<readonly PendingSummary[]> = [];
  const serverCalls: string[] = [];
  /** What the status bar sink received (issue #124), and a hook a test sets to react to `restart`. */
  const statusCalls: { connections: string[]; catalogs: Array<Catalog | undefined> } = {
    connections: [],
    catalogs: [],
  };
  const restartHook: { run: (() => void) | undefined } = { run: undefined };
  /**
   * The `setup.action`s that reached `deps.setup`. `binary` scripts the "Choose binary…" dialog:
   * `picked` is what the dialog returns, `current` the setting's value, `pickError` makes the
   * dialog reject, `writeError` makes the write reject, and `postedAtWrite` is how many messages the pane had received when the write
   * started (issue #86: `setup.binary chosen` must already be among them).
   */
  const setupCalls: string[] = [];
  const binary: {
    picked: string | undefined;
    current: string;
    pickError: Error | undefined;
    writeError: Error | undefined;
    postedAtWrite: number | undefined;
  } = {
    picked: undefined,
    current: '',
    pickError: undefined,
    writeError: undefined,
    postedAtWrite: undefined,
  };
  const focusCalls: boolean[] = [];
  /** How many times the controller asked to give the keyboard to the chat iframe again. */
  const viewFocuses = { count: 0 };
  const picked: SavedPermission[][] = [];
  const streams: Array<{ options: EventStreamOptions<V2Event>; aborted: () => boolean }> = [];
  /** The user's model preferences, editable by a test; `writes` records `setLastModel`. */
  const prefs: {
    setting: string | undefined;
    last: ModelRef | undefined;
    writes: ModelRef[];
    writeError: Error | undefined;
  } = { setting: undefined, last: undefined, writes: [], writeError: undefined };
  const deps: ChatControllerDeps = {
    preferences: {
      defaultModel: () => prefs.setting,
      lastModel: () => prefs.last,
      setLastModel: (ref) => {
        if (prefs.writeError !== undefined) return Promise.reject(prefs.writeError);
        prefs.writes.push(ref);
        prefs.last = ref;
        return Promise.resolve();
      },
    },
    createClient: () => api,
    editor,
    ...(sessionList === undefined ? {} : { sessionList }),
    ...(serverConfig === undefined ? {} : { serverConfig }),
    ...(mods === undefined ? {} : { mods }),
    log: {
      info: (m) => logs.push(`info: ${m}`),
      warn: (m) => logs.push(`warn: ${m}`),
      error: (m) => logs.push(`error: ${m}`),
      debug: (m) => logs.push(`debug: ${m}`),
    },
    memory: {
      get: (folder) => stored.get(folder),
      set: (folder, id) => {
        if (id === undefined) stored.delete(folder);
        else stored.set(folder, id);
        memoryWrites.push({ folder, id });
        return Promise.resolve();
      },
    },
    attention: {
      update: (requests) => {
        attentionCalls.push(requests);
      },
    },
    savedPermissions: {
      pickToRevoke: (items) => {
        picked.push(items);
        return picker(items);
      },
    },
    sessions: {
      confirmDelete: (info) => {
        confirmations.push(info);
        return confirmDelete(info);
      },
      confirmRevertDiscard: () => {
        discardAsked += 1;
        return confirmRevertDiscard();
      },
    },
    serverStatus: {
      connection: (connection) => {
        statusCalls.connections.push(connection.state);
      },
      catalog: (catalog) => {
        statusCalls.catalogs.push(catalog);
      },
    },
    server: {
      restart: () => {
        serverCalls.push('restart');
        restartHook.run?.();
      },
      showLogs: () => {
        serverCalls.push('showLogs');
      },
    },
    setup: {
      pickBinary: () => {
        setupCalls.push('binary.choose');
        return binary.pickError === undefined
          ? Promise.resolve(binary.picked)
          : Promise.reject(binary.pickError);
      },
      currentBinaryPath: () => binary.current,
      writeBinaryPath: (path) => {
        setupCalls.push(`binary.write:${path}`);
        binary.postedAtWrite = posted.length;
        return binary.writeError === undefined
          ? Promise.resolve()
          : Promise.reject(binary.writeError);
      },
      redetectBinary: () => {
        setupCalls.push('binary.redetect');
      },
      openBinarySettings: () => {
        setupCalls.push('binary.settings');
      },
      openServerSettings: () => {
        setupCalls.push('server.settings');
      },
      setServerPassword: () => {
        setupCalls.push('server.password');
      },
      openInstallGuide: () => {
        setupCalls.push('install.guide');
      },
      openFolder: () => {
        setupCalls.push('folder.open');
      },
    },
    ui: {
      setChatFocused: (focused) => {
        focusCalls.push(focused);
      },
      focusView: () => {
        viewFocuses.count += 1;
      },
    },
    runStream: ((options: EventStreamOptions<V2Event>) => {
      streams.push({ options, aborted: () => options.signal.aborted });
      return new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }) as ChatControllerDeps['runStream'],
  };
  // The tests below were written when the host had one webview: `onePane` keeps their calls.
  const controller = onePane(new ChatController(deps), {
    post: (message) => posted.push(message),
    canDeliver: () => view.ready,
  });
  const snapshots = (): Snapshot[] =>
    posted.flatMap((m) => (m.type === 'snapshot' ? [m.snapshot] : []));
  return {
    controller,
    posted,
    view,
    logs,
    memoryWrites,
    streams,
    snapshots,
    attentionCalls,
    serverCalls,
    statusCalls,
    restartHook,
    setupCalls,
    /** Scripts the "Choose binary…" dialog and the setting; see `binary` above. */
    binary,
    focusCalls,
    viewFocuses,
    picked,
    confirmations,
    /** How many times the "Discard for good" modal was shown. */
    discardAsked: () => discardAsked,
    prefs,
    /** Makes the host know a pending permission, as the stream would (needs a running server). */
    seedPermission: (id = 'per_1', sessionID = 'ses_1', save: string[] = ['*']) => {
      emit(streams, 'permission.asked', { id, sessionID, action: 'read', resources: ['x'], save });
    },
    /** Makes the host know a pending form, as the stream would (needs a running server). */
    seedForm: (id = 'frm_1', sessionID = 'ses_1') => {
      emit(streams, 'form.created', { form: questionForm(id, sessionID) });
    },
  };
}

/** Lets pending promise callbacks run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ready', () => {
  it('answers with the connection state and an empty snapshot when there is no server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.onWebviewReady();
    expect(posted).toEqual([
      { type: 'connection.state', connection: { state: 'starting' } },
      {
        type: 'snapshot',
        snapshot: {
          sessions: [],
          statuses: {},
          requests: { permissions: [], forms: [] },
          resolutions: [],
        },
      },
    ]);
  });

  it('answers with a real snapshot when the server is running', async () => {
    const { controller, snapshots, logs } = setup(fakeApi({ sessions: ['ses_a', 'ses_b'] }).api);
    controller.onServerState(RUNNING);
    await controller.onWebviewReady();
    expect(snapshots()[0]?.sessions.map((s) => s.id)).toEqual(['ses_a', 'ses_b']);
    expect(logs).toContain('info: webview ready');
    expect(logs).toContain('info: snapshot sent (2 sessions, open none)');
  });
});

// E10-mods, phase 3 (and the `mod.toggle` / `mods.action` cases of E10-mod-toggles, below).
// Protects against: a `mods.state` that is not re-sent after a `ready` (a
// reloaded chat document would lose its bands and commands, skill vscode-extension §4), a state
// message sent to a host that has no mods, a `mod.command.run` that reaches a mod without being
// listed or is left without a `request.result` (the prompt would stay locked), and a mod's compose
// that bypasses `isComposeInBounds`. The mods half is a FAKE (`fakeModsChat`): the real one is
// covered by `modsChat.test.ts` and the step-38 checks of `test:visual`.
describe('mods (E10-mods phase 3)', () => {
  const HELLO_STATE: ModsState = {
    bands: [{ modId: 'hello-station', modName: 'Hello Station', text: 'Hi', severity: 'info' }],
    commands: [{ modId: 'hello-station', name: 'hello-station:hello' }],
    listing: {
      enabled: true,
      persisted: true,
      mods: [
        {
          id: 'hello-station',
          name: 'Hello Station',
          version: '0.1.0',
          enabled: true,
          state: 'active',
        },
      ],
      skipped: [],
    },
  };
  const EMPTY_LISTING: ModsState['listing'] = {
    enabled: true,
    persisted: true,
    mods: [],
    skipped: [],
  };

  /**
   * A recording `ModsChat`; `change()` fires its listeners with the state the test set. `toggles`
   * and `actions` record what reached it; a `toggle` of `unknown-mod` rejects, as the real half does
   * for an id it never listed.
   */
  function fakeModsChat(initial: ModsState = HELLO_STATE) {
    let current = initial;
    const listeners = new Set<() => void>();
    const runs: Array<{ command: string; args: string; sessionID?: string }> = [];
    const toggles: Array<{ modId: string; enabled: boolean }> = [];
    const actions: string[] = [];
    const composeBound: Array<unknown> = [];
    const chat: ModsChat = {
      toggle: (modId, enabled) => {
        toggles.push({ modId, enabled });
        return modId === 'unknown-mod'
          ? Promise.reject(new Error('mod "unknown-mod" was not found in the mods folder'))
          : Promise.resolve();
      },
      action: (kind) => {
        actions.push(kind);
        return Promise.resolve();
      },
      state: () => current,
      onDidChange: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
      run: (command, args, sessionID) => {
        runs.push({ command, args, ...(sessionID === undefined ? {} : { sessionID }) });
        return args === 'boom' ? Promise.reject(new Error('it broke')) : Promise.resolve();
      },
      bindCompose: (handler) => {
        composeBound.push(handler);
      },
    };
    const sink: ModsSink = { event: () => undefined, chat };
    return {
      sink,
      runs,
      toggles,
      actions,
      listeners,
      change: (next: ModsState) => {
        current = next;
        for (const listener of [...listeners]) listener();
      },
    };
  }

  const modsMessages = (posted: HostToWebview[]) => posted.filter((m) => m.type === 'mods.state');

  it('sends the whole state after every ready, with or without a server', async () => {
    const mods = fakeModsChat();
    const { controller, posted } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    await controller.onWebviewReady();
    await controller.onWebviewReady();
    expect(modsMessages(posted)).toEqual([
      { type: 'mods.state', ...HELLO_STATE },
      { type: 'mods.state', ...HELLO_STATE },
    ]);
    // It comes right after the connection state, before the snapshot.
    expect(posted.map((m) => m.type).slice(0, 3)).toEqual([
      'connection.state',
      'mods.state',
      'snapshot',
    ]);
  });

  it('republishes on each change, and stops after dispose', () => {
    const mods = fakeModsChat();
    const { controller, posted } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    mods.change({ bands: [], commands: [], listing: EMPTY_LISTING });
    expect(modsMessages(posted)).toEqual([
      { type: 'mods.state', bands: [], commands: [], listing: EMPTY_LISTING },
    ]);
    controller.dispose();
    mods.change(HELLO_STATE);
    expect(modsMessages(posted)).toHaveLength(1);
    expect(mods.listeners.size).toBe(0);
  });

  it('sends no mods.state when the host has no mods', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.onWebviewReady();
    expect(modsMessages(posted)).toEqual([]);
  });

  it('runs a listed command and answers request.result, logging the name but not the arguments', async () => {
    const mods = fakeModsChat();
    const { controller, posted, logs } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    await controller.handle({
      type: 'mod.command.run',
      requestId: 'r1',
      name: 'hello-station:hello',
      args: 'secret-args',
      sessionID: 'ses_1',
    });
    expect(mods.runs).toEqual([
      { command: 'hello-station:hello', args: 'secret-args', sessionID: 'ses_1' },
    ]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: mod command hello-station:hello ran');
    expect(logs.join(' | ')).not.toContain('secret-args');
  });

  // E10-mod-toggles (issue #181). FABRICATED `ModsChat` and panes (a second one attached by hand):
  // they protect that `mod.toggle` and `mods.action` reach the mods half, that a failure is a notice
  // to the pane that asked and to no other (a toggle of one tab must not paint an error in another),
  // that nothing is answered on success (the outcome is the next `mods.state`), that the log never
  // carries text from a mod, and that a host with no mods half says so instead of staying silent.
  // The real half's refusal of an unknown id is covered by `modsChat.test.ts`.
  it('mod.toggle reaches the mods chat and a failure is a notice to the pane that asked only', async () => {
    const mods = fakeModsChat();
    const { controller, posted, logs } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    const other: HostToWebview[] = [];
    controller.attachPane({ post: (message) => other.push(message) });
    await controller.handle({ type: 'mod.toggle', modId: 'hello-station', enabled: false });
    expect(mods.toggles).toEqual([{ modId: 'hello-station', enabled: false }]);
    expect(posted.filter((m) => m.type === 'notice')).toEqual([]);
    await controller.handle({ type: 'mod.toggle', modId: 'unknown-mod', enabled: true });
    expect(mods.toggles.at(-1)).toEqual({ modId: 'unknown-mod', enabled: true });
    expect(posted.filter((m) => m.type === 'notice')).toMatchObject([
      { type: 'notice', level: 'warning' },
    ]);
    expect(JSON.stringify(posted.filter((m) => m.type === 'notice'))).toContain('unknown-mod');
    expect(other.filter((m) => m.type === 'notice')).toEqual([]);
    expect(logs.some((line) => line.startsWith('warn: mod.toggle failed:'))).toBe(true);
  });

  it('mods.action reaches the mods chat', async () => {
    const mods = fakeModsChat();
    const { controller } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    await controller.handle({ type: 'mods.action', action: 'openSettings' });
    await controller.handle({ type: 'mods.action', action: 'openFolder' });
    expect(mods.actions).toEqual(['openSettings', 'openFolder']);
  });

  it('mod.toggle and mods.action answer a notice when there is no mods chat half', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'mod.toggle', modId: 'hello-station', enabled: false });
    await controller.handle({ type: 'mods.action', action: 'openFolder' });
    expect(posted.filter((m) => m.type === 'notice')).toMatchObject([
      { level: 'warning', error: { message: 'Mods are not available' } },
      { level: 'warning', error: { message: 'Mods are not available' } },
    ]);
  });

  // Issue #155. FABRICATED `ModsChat` and a fake api; protects the premise of the webview fix: the
  // host runs a mod command with no server (not-started), never restarts it and never calls the api.
  it('runs a mod command in not-started without starting the server or calling the api', async () => {
    const mods = fakeModsChat();
    const fake = fakeApi();
    const { controller, posted, serverCalls } = setup(
      fake.api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    await controller.handle({
      type: 'mod.command.run',
      requestId: 'r1',
      name: 'hello-station:hello',
      args: 'Ana',
    });
    expect(mods.runs).toHaveLength(1);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(serverCalls).not.toContain('restart');
    expect(fake.calls).toEqual([]);
  });

  it('answers the failure of a command as an error result', async () => {
    const mods = fakeModsChat();
    const { controller, posted } = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    await controller.handle({
      type: 'mod.command.run',
      requestId: 'r1',
      name: 'hello-station:hello',
      args: 'boom',
    });
    expect(posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'r1',
      error: { message: 'it broke' },
    });
  });

  it('answers CommandUnavailable for a name the host did not list, and without a mods half', async () => {
    const mods = fakeModsChat();
    const withMods = setup(
      fakeApi().api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mods.sink,
    );
    await withMods.controller.handle({
      type: 'mod.command.run',
      requestId: 'r1',
      name: 'hello-station:nope',
      args: '',
    });
    expect(mods.runs).toEqual([]);
    expect(withMods.posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'r1',
      error: { code: 'CommandUnavailable' },
    });
    const without = setup(fakeApi().api);
    await without.controller.handle({
      type: 'mod.command.run',
      requestId: 'r2',
      name: 'hello-station:hello',
      args: '',
    });
    expect(without.posted.at(-1)).toMatchObject({
      requestId: 'r2',
      error: { code: 'CommandUnavailable' },
    });
  });

  /**
   * Protects #169: a mod's compose reaches the pane as `prompt.compose` with `send: false`, so a
   * mod can never send a prompt. Fabricated pane; passed on Windows 11 (03/11/2026). The
   * real-window side is `test:visual` step 38 M9a/M9b.
   */
  it('composeFromMod hands the pane a prompt.compose with no files and send false, and refuses a blank text', () => {
    const { controller, posted, logs } = setup(fakeApi().api);
    expect(controller.composeFromMod(controller.pane.id, 'hello-station', 'Say hi')).toEqual({
      status: 'composed',
    });
    expect(posted).toContainEqual({
      type: 'prompt.compose',
      text: 'Say hi',
      files: [],
      send: false,
    });
    expect(logs).toContain('info: mod hello-station composed a prompt');
    expect(logs.join(' | ')).not.toContain('Say hi');
    expect(controller.composeFromMod(controller.pane.id, 'hello-station', '   ')).toMatchObject({
      status: 'rejected',
      error: { code: 'ComposeRefused' },
    });
    expect(controller.composeFromMod(999, 'hello-station', 'x')).toMatchObject({
      status: 'rejected',
    });
  });
});

describe('prompt.send', () => {
  it('creates a session when none is open, remembers it, publishes it and sends with the delivery', async () => {
    const { api, calls, prompts } = fakeApi();
    const { controller, posted, memoryWrites, snapshots, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    expect(calls.indexOf('session.create')).toBeLessThan(calls.indexOf('session.prompt'));
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: 'ses_new' }]);
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_new');
    expect(prompts).toEqual([{ sessionID: 'ses_new', text: 'hi', delivery: 'queue' }]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: prompt accepted for ses_new (input msg_in)');
  });

  it('reuses the open session instead of creating one', async () => {
    const { api, calls } = fakeApi({ sessions: ['ses_old'] });
    const { controller } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    expect(calls).not.toContain('session.create');
    expect(calls).toContain('session.prompt');
  });

  it('answers a server error with a scrubbed ErrorInfo', async () => {
    const { api } = fakeApi({
      promptImpl: () =>
        // The real client rejects with the server's error BODY (an object), not an Error.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({
          _tag: 'SessionBusyError',
          message: `busy at ${SERVER.url} (token ${SERVER.password})`,
        }),
    });
    const { controller, posted } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    const result = posted.at(-1);
    expect(result).toMatchObject({
      type: 'request.result',
      requestId: 'r1',
      error: { code: 'SessionBusyError' },
    });
    expect(JSON.stringify(result)).not.toContain('43211');
    expect(JSON.stringify(result)).not.toContain(SERVER.password);
  });

  it('refuses an attachment the picker never emitted (AttachmentRejected)', async () => {
    const { api, calls } = fakeApi();
    const { controller, posted } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'look',
      delivery: 'queue',
      files: [{ uri: 'file:///C:/work/.env', name: '.env' }],
    });
    expect(calls).not.toContain('session.prompt');
    expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
  });

  it('sends the attachments the picker emitted', async () => {
    const picked = [{ uri: 'file:///C:/work/src/a.ts', name: 'src/a.ts' }];
    const { api, prompts } = fakeApi();
    const { controller, posted } = setup(api, 'ses_old', fakeEditor({ picked }).editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'attachments.pick', requestId: 'p1' });
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'look',
      delivery: 'queue',
      files: picked,
    });
    expect(prompts).toEqual([
      { sessionID: 'ses_old', text: 'look', delivery: 'queue', files: picked },
    ]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
  });

  it('answers ServerUnavailable when the server is not running', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    expect(posted.at(-1)).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });
});

describe('open session memory', () => {
  it('forgets a remembered session that the server no longer has', async () => {
    const { api } = fakeApi({
      messageListImpl: () =>
        // Same as above: the client throws the 404 body, not an Error.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({ _tag: 'SessionNotFoundError', message: 'Session not found' }),
    });
    const { controller, memoryWrites, snapshots, posted } = setup(api, 'ses_gone');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: undefined }]);
    expect(snapshots().at(-1)?.open).toBeUndefined();
    // Not a restored tab (issue #77): the remembered session of the side-bar view is forgotten
    // silently, as before; only a session bound by `restorePane` earns the notice.
    expect(posted.filter((m) => m.type === 'notice')).toEqual([]);
  });

  it('reopens the remembered session with its history on startup', async () => {
    const messages = [
      wire<SessionMessageInfo>('{"id":"msg_u","type":"user","text":"hi","time":{"created":1}}'),
      wire<SessionMessageInfo>(
        '{"id":"msg_a","type":"assistant","agent":"build","model":{"id":"m","providerID":"p"},"time":{"created":2},"content":[{"type":"text","text":"yo"}]}',
      ),
    ];
    // REST returns newest first.
    const { api } = fakeApi({ sessions: ['ses_old'], messages: [...messages].reverse() });
    const { controller, snapshots } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    const open = snapshots().at(-1)?.open;
    expect(open?.messages.map((m) => m.id)).toEqual(['msg_u', 'msg_a']);
    expect(open?.parts['msg_a']).toEqual([{ type: 'text', id: 'msg_a#0', text: 'yo' }]);
  });

  it('shows busy for an active session and error when the newest message is a failed idle', async () => {
    const failed = wire<SessionMessageInfo>(
      '{"id":"msg_i","type":"idle","outcome":"failed","time":{"created":3},"error":{"type":"provider.no-route","message":"nope"}}',
    );
    const { api } = fakeApi({ sessions: ['ses_old'], messages: [failed] });
    const { controller, snapshots } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.statuses['ses_old']).toEqual({
      type: 'error',
      error: { code: 'provider.no-route', message: 'nope' },
    });

    const busy = fakeApi({ sessions: ['ses_old'], active: { ses_old: { type: 'running' } } });
    const second = setup(busy.api, 'ses_old');
    second.controller.onServerState(RUNNING);
    await second.controller.resync();
    expect(second.snapshots().at(-1)?.statuses['ses_old']).toEqual({ type: 'busy' });
  });
});

describe('resync', () => {
  it('publishes only the newest of two overlapping snapshots', async () => {
    const resolvers: Array<(value: { data: SessionInfo[]; cursor: object }) => void> = [];
    const { api } = fakeApi({
      listImpl: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    });
    const { controller, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    const first = controller.resync();
    const second = controller.resync();
    await flush();
    resolvers[1]?.({ data: [sessionInfo('ses_new')], cursor: {} });
    resolvers[0]?.({ data: [sessionInfo('ses_stale')], cursor: {} });
    await Promise.all([first, second]);
    expect(snapshots().map((s) => s.sessions.map((x) => x.id))).toEqual([['ses_new']]);
  });

  it('does not drop a message that streamed in while the snapshot was being read (review BLOCKER)', async () => {
    let release: (value: { data: SessionInfo[]; cursor: object }) => void = () => undefined;
    const { api } = fakeApi({
      listImpl: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const { controller, streams, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    const pending = controller.resync(); // REST reads start with nothing in flight
    await flush();
    const options = streams[0]?.options;
    const send = (type: string, data: object) =>
      options?.onEvent(wire<V2Event>(JSON.stringify({ id: type, created: 5, type, data })));
    const a = { sessionID: 'ses_open', assistantMessageID: 'msg_live' };
    send('session.step.started', {
      ...a,
      agent: 'build',
      model: { id: 'm', providerID: 'p' },
      started: 5,
    });
    send('session.text.started', { ...a, ordinal: 0 });
    send('session.text.delta', { ...a, ordinal: 0, delta: 'streaming' });
    release({ data: [sessionInfo('ses_open')], cursor: {} });
    await pending;
    const open = snapshots().at(-1)?.open;
    expect(open?.messages.map((m) => m.id)).toEqual(['msg_live']);
    expect(open?.parts['msg_live']).toEqual([
      { type: 'text', id: 'msg_live#0', text: 'streaming' },
    ]);
  });

  it('publishes idle when the turn ended while the snapshot was being read (review round 2)', async () => {
    let release: (value: { data: SessionInfo[]; cursor: object }) => void = () => undefined;
    const { api } = fakeApi({
      active: { ses_open: { type: 'running' } }, // REST says running...
      listImpl: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const { controller, streams, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    const pending = controller.resync();
    await flush();
    // ...but the turn finishes before the snapshot is published.
    streams[0]?.options.onEvent(
      wire<V2Event>(
        '{"id":"e","created":9,"type":"session.execution.succeeded","data":{"sessionID":"ses_open"}}',
      ),
    );
    release({ data: [sessionInfo('ses_open')], cursor: {} });
    await pending;
    expect(snapshots().at(-1)?.statuses['ses_open']).toEqual({ type: 'idle' });
  });

  it('refreshes on server.connected and on location.shutdown', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams, logs } = setup(api);
    controller.onServerState(RUNNING);
    const options = streams[0]?.options;
    options?.onEvent(wire<V2Event>('{"id":"e","type":"server.connected","data":{}}'));
    await flush();
    options?.onEvent(wire<V2Event>('{"id":"e2","created":1,"type":"location.shutdown","data":{}}'));
    await flush();
    expect(calls.filter((c) => c === 'session.list')).toHaveLength(2);
    expect(logs).toContain('info: event stream connected');
  });

  it('logs a finished turn with its outcome', () => {
    const { api } = fakeApi();
    const { controller, streams, logs } = setup(api);
    controller.onServerState(RUNNING);
    streams[0]?.options.onEvent(
      wire<V2Event>(
        '{"id":"e","created":1,"type":"session.execution.succeeded","data":{"sessionID":"ses_1"}}',
      ),
    );
    expect(logs).toContain('info: turn finished: succeeded for ses_1');
  });
});

// Issue #25. The compaction message and the usage totals follow what the planner's spike saw on a
// real opencode 2.0.32 (Windows 11, 22/10/2026); the controller is driven with a FAKE client, so
// this protects OUR wiring: the boundary reaching the snapshot, the stream winning over an older
// REST read (one case per direction, opencode-api §4), and the resync on `compaction.ended` of the
// open session only.
describe('context usage (issue #25)', () => {
  const compaction = (status: string, created: number): SessionMessageInfo =>
    wire<SessionMessageInfo>(
      // A failed message carries `error` (types of 2.0.32), which the notice line now reads.
      `{"id":"msg_c${String(created)}","type":"compaction","status":"${status}","reason":"manual","summary":"s","error":{"type":"compaction.unavailable","message":"Nothing to compact yet"},"time":{"created":${String(created)}}}`,
    );
  const usageRow = (id: string, input: number): SessionInfo =>
    wire<SessionInfo>(
      `{"id":"${id}","projectID":"p","cost":0.5,"tokens":{"input":${String(input)},"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1,"updated":2},"location":{"directory":"C:\\\\work"}}`,
    );

  it('puts the time of the last completed compaction in the open session of the snapshot', async () => {
    const { api } = fakeApi({
      messages: [compaction('running', 900), compaction('completed', 500)],
    });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.open?.compactedAt).toBe(500);
  });

  it('leaves compactedAt out when no compaction completed', async () => {
    const { api } = fakeApi({ messages: [compaction('failed', 900)] });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.open).toBeDefined();
    expect(snapshots().at(-1)?.open?.compactedAt).toBeUndefined();
  });

  it('carries the REST totals of each row as usage', async () => {
    const { api } = fakeApi({
      listImpl: () => Promise.resolve({ data: [usageRow('ses_a', 700)], cursor: {} }),
    });
    const { controller, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.sessions[0]?.usage).toEqual({
      cost: 0.5,
      tokens: { input: 700, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it('lets a usage update that arrived while REST was being read win over the older row', async () => {
    let release: (value: { data: SessionInfo[]; cursor: object }) => void = () => undefined;
    const { api } = fakeApi({
      listImpl: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const { controller, streams, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    const pending = controller.resync();
    await flush();
    emit(streams, 'session.usage.updated', {
      sessionID: 'ses_a',
      cost: 0.75,
      tokens: { input: 900, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
    release({ data: [usageRow('ses_a', 700)], cursor: {} });
    await pending;
    expect(snapshots().at(-1)?.sessions[0]?.usage?.tokens.input).toBe(900);
    expect(snapshots().at(-1)?.sessions[0]?.usage?.cost).toBe(0.75);
  });

  it('does not let a usage update from before the resync overwrite a newer REST row', async () => {
    const { api } = fakeApi({
      listImpl: () => Promise.resolve({ data: [usageRow('ses_a', 700)], cursor: {} }),
    });
    const { controller, streams, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'session.usage.updated', {
      sessionID: 'ses_a',
      cost: 0.1,
      tokens: { input: 5, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
    await controller.resync();
    expect(snapshots().at(-1)?.sessions[0]?.usage?.tokens.input).toBe(700);
  });

  it('logs a usage update with the session id and a token count only', () => {
    const { controller, streams, logs } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    emit(streams, 'session.usage.updated', {
      sessionID: 'ses_a',
      cost: 0,
      tokens: { input: 4951, output: 4, reasoning: 0, cache: { read: 4608, write: 0 } },
    });
    expect(logs).toContain('info: usage updated for ses_a: 9563 tokens');
  });

  it('resyncs when the OPEN session finishes a compaction, and only then', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams, logs } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    const before = calls.filter((c) => c === 'session.list').length;
    emit(streams, 'session.compaction.ended', {
      sessionID: 'ses_other',
      reason: 'manual',
      text: 't',
    });
    await flush();
    expect(calls.filter((c) => c === 'session.list')).toHaveLength(before);
    emit(streams, 'session.compaction.ended', {
      sessionID: 'ses_open',
      reason: 'manual',
      text: 't',
    });
    await flush();
    expect(calls.filter((c) => c === 'session.list')).toHaveLength(before + 1);
    expect(logs).toContain('info: compaction ended for ses_open; refreshing the snapshot');
  });

  // Issue #125: the line "Conversation compacted" must be published BEFORE the resync, and the
  // resync still happens (it carries `compactedAt`).
  it('publishes the compaction line of the open session and then resyncs', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams, posted } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    const before = calls.filter((c) => c === 'session.list').length;
    emit(streams, 'session.compaction.started', {
      sessionID: 'ses_open',
      reason: 'manual',
      inputID: 'msg_in',
    });
    emit(streams, 'session.compaction.ended', {
      sessionID: 'ses_open',
      reason: 'manual',
      text: 't',
    });
    await flush();
    const lines = posted.flatMap((m) =>
      m.type === 'message.upserted' && m.message.kind === 'notice' ? [m.message] : [],
    );
    expect(lines.map((m) => [m.id, m.compaction])).toEqual([
      ['msg_in', 'running'],
      ['msg_in', 'completed'],
    ]);
    expect(calls.filter((c) => c === 'session.list')).toHaveLength(before + 1);
  });
});

describe('server state', () => {
  it('starts one stream per running server and ignores a repeated running state', () => {
    const { controller, streams } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    controller.onServerState(RUNNING);
    expect(streams).toHaveLength(1);
  });

  it('aborts the stream and publishes stopped when the server stops', () => {
    const { controller, streams, posted } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    controller.onServerState({ kind: 'stopping' });
    controller.onServerState({ kind: 'stopped' });
    expect(streams[0]?.aborted()).toBe(true);
    expect(posted.at(-1)).toEqual({ type: 'connection.state', connection: { state: 'stopped' } });
  });

  it('maps an unavailable server to an unavailable connection with the reason', () => {
    const { controller, posted } = setup(fakeApi().api);
    controller.onServerState({ kind: 'unavailable', reason: 'exited', message: 'it died' });
    expect(posted.at(-1)).toEqual({
      type: 'connection.state',
      connection: {
        state: 'unavailable',
        reason: 'exited',
        error: { code: 'exited', message: 'it died' },
      },
    });
  });

  // E2 (issue #85). Fabricated states: they pin the copy, not what a real detection produces.
  it('copies the binary diagnosis of an unavailable server to the connection, and only then', () => {
    const { controller, posted } = setup(fakeApi().api);
    const binary = {
      settingPath: 'C:\\opencode.exe',
      checks: [
        {
          source: 'setting' as const,
          path: 'C:\\opencode.exe',
          outcome: 'invalid' as const,
          detail: 'the file does not exist',
        },
      ],
    };
    controller.onServerState({
      kind: 'unavailable',
      reason: 'binary-missing',
      message: 'no binary',
      binary,
    });
    expect(posted.at(-1)).toEqual({
      type: 'connection.state',
      connection: {
        state: 'unavailable',
        reason: 'binary-missing',
        error: { code: 'binary-missing', message: 'no binary' },
        binary,
      },
    });
    controller.onServerState({ kind: 'unavailable', reason: 'start-failed', message: 'boom' });
    const last = posted.at(-1);
    expect(last).toMatchObject({ connection: { state: 'unavailable', reason: 'start-failed' } });
    expect(JSON.stringify(last)).not.toContain('binary"');
  });

  it('shows connected on a connected stream and reconnecting (scrubbed) on a lost one', () => {
    const { controller, streams, posted } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    streams[0]?.options.onState({ kind: 'connected' });
    expect(posted.at(-1)).toEqual({
      type: 'connection.state',
      connection: { state: 'connected', serverVersion: '2.0.32' },
    });
    streams[0]?.options.onState({
      kind: 'reconnecting',
      attempt: 2,
      error: new Error(`failed at ${SERVER.url}`),
    });
    const last = posted.at(-1);
    expect(last).toMatchObject({ connection: { state: 'reconnecting', attempt: 2 } });
    expect(JSON.stringify(last)).not.toContain('43211');
  });

  it('dispose aborts the stream synchronously', () => {
    const { controller, streams } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    controller.dispose();
    expect(streams[0]?.aborted()).toBe(true);
  });
});

describe('other webview messages', () => {
  it('opens a session after checking that it exists', async () => {
    const { api, calls } = fakeApi({ sessions: ['ses_x'] });
    const { controller, memoryWrites, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.open', requestId: 'r2', sessionID: 'ses_x' });
    expect(calls).toContain('session.get');
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: 'ses_x' }]);
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_x');
  });
});

describe('session.abort (issue #16)', () => {
  it('interrupts without resume, answers ok and logs the stable line', async () => {
    const { api, interrupts, calls } = fakeApi();
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.abort', requestId: 'a1', sessionID: 'ses_1' });
    expect(interrupts).toEqual([{ sessionID: 'ses_1' }]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'a1' });
    expect(logs).toContain('info: abort requested for ses_1 (interrupted: true)');
    expect(calls).not.toContain('session.list');
  });

  it('resyncs when the server had nothing to interrupt (stale busy in the webview)', async () => {
    const { api, calls } = fakeApi({
      interruptImpl: () => Promise.resolve({ interrupted: false }),
    });
    const { controller, logs, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.abort', requestId: 'a1', sessionID: 'ses_1' });
    expect(logs).toContain('info: abort requested for ses_1 (interrupted: false)');
    expect(calls).toContain('session.list');
    expect(snapshots()).toHaveLength(1);
  });

  it('answers a scrubbed error when the server rejects the interrupt', async () => {
    const { api } = fakeApi({
      interruptImpl: () =>
        // The client throws the server's error body (an object), not an Error.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({
          _tag: 'SessionNotFoundError',
          message: `Session not found at ${SERVER.url} with ${SERVER.password}`,
        }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.abort', requestId: 'a1', sessionID: 'ses_1' });
    const result = posted.at(-1);
    expect(result).toMatchObject({ requestId: 'a1', error: { code: 'SessionNotFoundError' } });
    expect(JSON.stringify(result)).not.toContain('43211');
    expect(JSON.stringify(result)).not.toContain(SERVER.password);
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'session.abort', requestId: 'a1', sessionID: 'ses_1' });
    expect(posted.at(-1)).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });
});

// Issue #125. The fake client answers the item the real route would (shape read in the types and
// the tag's client test), so this protects OUR handler: `delivery: 'queue'`, the answer, the stable
// log line and the scrubbed error. It does not prove what a real server does with the call.
describe('session.compact (issue #125)', () => {
  it('asks the server to compact with delivery queue, answers ok and logs the stable line', async () => {
    const { api, compacts } = fakeApi();
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.compact', requestId: 'c1', sessionID: 'ses_1' });
    expect(compacts).toEqual([{ sessionID: 'ses_1', delivery: 'queue' }]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'c1' });
    expect(logs).toContain('info: compaction requested for ses_1 (input msg_cmp)');
  });

  it('answers a scrubbed error when the server rejects it', async () => {
    const { api } = fakeApi({
      compactError: {
        _tag: 'SessionNotFoundError',
        message: `Session not found at ${SERVER.url} with ${SERVER.password}`,
      },
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.compact', requestId: 'c1', sessionID: 'ses_1' });
    const result = posted.at(-1);
    expect(result).toMatchObject({ requestId: 'c1', error: { code: 'SessionNotFoundError' } });
    expect(JSON.stringify(result)).not.toContain('43211');
    expect(JSON.stringify(result)).not.toContain(SERVER.password);
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'session.compact', requestId: 'c1', sessionID: 'ses_1' });
    expect(posted.at(-1)).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });
});

describe('editor actions and attachments', () => {
  it('forwards each editor message to the editor with the exact arguments', async () => {
    const { editor, calls } = fakeEditor();
    const { controller } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'editor.open', path: 'src/a.ts', line: 42, column: 7 });
    await controller.handle({ type: 'editor.insert', text: 'const $x = 1;' });
    await controller.handle({ type: 'editor.newFile', text: 'echo hi', language: 'shellscript' });
    await controller.handle({ type: 'clipboard.write', text: 'copied' });
    expect(calls).toEqual([
      ['open', 'src/a.ts', 42, 7, undefined],
      ['insert', 'const $x = 1;'],
      ['newFile', 'echo hi', 'shellscript'],
      ['copy', 'copied'],
    ]);
  });

  it('never writes the inserted or copied text to the log', async () => {
    const secret = 'API_KEY=sk-very-secret';
    const { controller, logs } = setup(fakeApi().api);
    await controller.handle({ type: 'editor.insert', text: secret });
    await controller.handle({ type: 'clipboard.write', text: secret });
    await controller.handle({ type: 'editor.newFile', text: secret });
    expect(logs.join(' | ')).not.toContain(secret);
  });

  it('works without a server: the editor never depends on the client', async () => {
    const { editor, calls } = fakeEditor();
    const { controller, posted } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'editor.insert', text: 'x' });
    expect(calls).toEqual([['insert', 'x']]);
    expect(posted).toEqual([]);
  });

  it('turns a failing editor action into a scrubbed warning notice and a warn log', async () => {
    const failure = Object.assign(new Error(`cannot reach ${SERVER.url} (${SERVER.password})`), {
      name: 'NoActiveEditor',
    });
    const { editor } = fakeEditor({ failWith: failure });
    const { controller, posted, logs } = setup(fakeApi().api, undefined, editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'editor.insert', text: 'x' });
    const notice = posted.find((m) => m.type === 'notice');
    expect(notice).toMatchObject({ level: 'warning', error: { code: 'NoActiveEditor' } });
    expect(JSON.stringify(notice)).not.toContain('43211');
    expect(JSON.stringify(notice)).not.toContain(SERVER.password);
    expect(logs.some((line) => line.startsWith('warn: editor.insert failed: NoActiveEditor'))).toBe(
      true,
    );
  });

  it('answers attachments.pick with the picked files and then a successful result', async () => {
    const picked = [{ uri: 'file:///C:/work/a.ts', name: 'a.ts' }];
    const { editor } = fakeEditor({ picked });
    const { controller, posted } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'attachments.pick', requestId: 'p1' });
    expect(posted).toEqual([
      { type: 'attachments.picked', requestId: 'p1', files: picked },
      { type: 'request.result', requestId: 'p1' },
    ]);
  });

  // E2 (issue #85, decision P11). Fake editor: it records the kind the controller passes on; the
  // dialog filter itself is UNVERIFIED (a native dialog cannot be driven by the test API).
  it('passes the kind of attachments.pick to the picker, file by default', async () => {
    const { editor, calls } = fakeEditor();
    const { controller } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'attachments.pick', requestId: 'p1' });
    await controller.handle({ type: 'attachments.pick', requestId: 'p2', kind: 'image' });
    expect(calls).toEqual([
      ['pickFiles', 'file'],
      ['pickFiles', 'image'],
    ]);
  });

  it('answers a failing picker through request.result', async () => {
    const { editor } = fakeEditor({ failWith: new Error('dialog failed') });
    const { controller, posted } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'attachments.pick', requestId: 'p1' });
    expect(posted.at(-1)).toMatchObject({ requestId: 'p1', error: { message: 'dialog failed' } });
  });
});

// E7-file-context (issues #28/#29). Provenance: a FAKE client and a fake editor; the entry shapes
// copy the ones the planner saw in a spike against a real opencode 2.0.32 (Windows 11,
// 22/10/2026): `{path, type}`, directories with a trailing `\`. They confirm the controller's
// logic (whitelist, abort of the superseded search, scrubbing), not the contract with the server;
// the round trip over HTTP is `chatController.e2e.test.ts` and the real server is the opt-in suite.
describe('file mentions and editor context (issues #28/#29)', () => {
  const found = (...paths: string[]): FileFindOutput => ({
    location: LOCATION,
    data: paths.map((path) => ({
      path,
      type: path.endsWith('\\') ? ('directory' as const) : ('file' as const),
    })),
  });
  // The controller maps results with the `path` of the machine running the test, and SERVER's
  // folder is a Windows one: building the expected reference the same way keeps the case valid on
  // Linux and macOS (where `C:\work` is just an odd relative folder name).
  const refOf = (relative: string) => ({
    uri: pathToFileURL(path.resolve(SERVER.folder, relative)).href,
    name: relative,
  });
  const sendWith = (files: PromptFileRef[], text = 'look') =>
    ({
      type: 'prompt.send',
      requestId: 'r1',
      text,
      delivery: 'queue',
      files,
    }) satisfies WebviewToHost;

  it('asks the server for files only, with the limit, and maps the answer', async () => {
    const { api, finds } = fakeApi({
      findImpl: () => Promise.resolve(found('src/a.ts', 'src/shared\\', 'src\\b.ts')),
    });
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'needle' });
    expect(finds).toEqual([{ query: 'needle', type: 'file', limit: FILE_SEARCH_LIMIT }]);
    expect(posted.at(-1)).toEqual({
      type: 'files.found',
      requestId: 'f1',
      query: 'needle',
      files: [refOf('src/a.ts'), refOf('src/b.ts')],
    });
    // The count only: the query is the user's words.
    expect(logs).toContain('info: file search: 2 results');
    expect(logs.join(' | ')).not.toContain('needle');
  });

  it('never answers a search with a request.result and leaves Send usable', async () => {
    const { api } = fakeApi({ findImpl: () => Promise.resolve(found('a.ts')) });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    expect(posted.some((m) => m.type === 'request.result')).toBe(false);
  });

  it('answers a search without a server with ServerUnavailable inside files.found', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    expect(posted).toEqual([
      {
        type: 'files.found',
        requestId: 'f1',
        query: 'a',
        files: [],
        error: { code: 'ServerUnavailable', message: 'The opencode server is not running' },
      },
    ]);
  });

  it('scrubs the server URL and password from a failed search', async () => {
    const { api } = fakeApi({
      findImpl: () =>
        // The real client rejects with the server's error BODY (an object), not an Error.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({
          _tag: 'UnauthorizedError',
          message: `no at ${SERVER.url} ${SERVER.password}`,
        }),
    });
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    const answer = posted.at(-1);
    expect(answer).toMatchObject({
      type: 'files.found',
      files: [],
      error: { code: 'UnauthorizedError' },
    });
    expect(JSON.stringify(answer)).not.toContain('43211');
    expect(JSON.stringify(answer)).not.toContain(SERVER.password);
    expect(logs).toContain('warn: file search failed: UnauthorizedError');
  });

  it('aborts the superseded search and publishes only the newest answer', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const resolvers: Array<(output: FileFindOutput) => void> = [];
    const { api } = fakeApi({
      findImpl: (_input, options) => {
        signals.push(options?.signal);
        return new Promise<FileFindOutput>((resolve) => resolvers.push(resolve));
      },
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    const first = controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    const second = controller.handle({ type: 'files.search', requestId: 'f2', query: 'ab' });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    // The old one resolves late: it must not be published.
    resolvers[0]?.(found('old.ts'));
    resolvers[1]?.(found('new.ts'));
    await Promise.all([first, second]);
    const answers = posted.filter((m) => m.type === 'files.found');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ requestId: 'f2', files: [{ name: 'new.ts' }] });
  });

  // Defends the popup from staying on "Searching…" when the server stops mid-search (review of
  // E7-file-context, round 2, W1). Synthetic: a fake client whose promise the test settles by hand.
  it('answers its own requestId with ServerUnavailable when the server stops mid-search', async () => {
    const resolvers: Array<(output: FileFindOutput) => void> = [];
    const { api } = fakeApi({
      findImpl: () => new Promise<FileFindOutput>((resolve) => resolvers.push(resolve)),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    const pending = controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    controller.onServerState({ kind: 'stopped' });
    resolvers[0]?.(found('a.ts'));
    await pending;
    expect(posted.filter((m) => m.type === 'files.found')).toEqual([
      {
        type: 'files.found',
        requestId: 'f1',
        query: 'a',
        files: [],
        error: { code: 'ServerUnavailable', message: 'The opencode server is not running' },
      },
    ]);
  });

  it('also answers with ServerUnavailable when the aborted find() rejects', async () => {
    const { api } = fakeApi({
      findImpl: (_input, options) =>
        new Promise<FileFindOutput>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    const pending = controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    controller.onServerState({ kind: 'stopped' });
    await pending;
    expect(posted.filter((m) => m.type === 'files.found')).toMatchObject([
      { requestId: 'f1', files: [], error: { code: 'ServerUnavailable' } },
    ]);
  });

  it('stays silent for a search replaced by a newer one whose find() rejects on abort', async () => {
    const resolvers: Array<(output: FileFindOutput) => void> = [];
    const { api } = fakeApi({
      findImpl: (_input, options) =>
        new Promise<FileFindOutput>((resolve, reject) => {
          resolvers.push(resolve);
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    const first = controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    const second = controller.handle({ type: 'files.search', requestId: 'f2', query: 'ab' });
    resolvers[1]?.(found('new.ts'));
    await Promise.all([first, second]);
    const answers = posted.filter((m) => m.type === 'files.found');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ requestId: 'f2' });
  });

  it('accepts a prompt file the search offered, and refuses one it invented', async () => {
    const { api, prompts } = fakeApi({ findImpl: () => Promise.resolve(found('src/a.ts')) });
    const { controller, posted } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    const offered = refOf('src/a.ts');
    await controller.handle(sendWith([offered]));
    expect(prompts).toEqual([
      { sessionID: 'ses_old', text: 'look', delivery: 'queue', files: [offered] },
    ]);
    await controller.handle(sendWith([{ uri: 'file:///C:/work/.env', name: '.env' }]));
    expect(prompts).toHaveLength(1);
    expect(posted.at(-1)).toMatchObject({
      error: { code: 'AttachmentRejected', message: 'Only files chosen in the chat can be sent' },
    });
  });

  it('forgets the oldest offered uri after OFFERED_URIS_MAX results', async () => {
    let next = 0;
    const { api, prompts } = fakeApi({
      findImpl: () => {
        const paths = Array.from({ length: FILE_SEARCH_LIMIT }, () => `f${String(next++)}.ts`);
        return Promise.resolve(found(...paths));
      },
    });
    const { controller } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    const searches = Math.ceil(OFFERED_URIS_MAX / FILE_SEARCH_LIMIT) + 1;
    for (let index = 0; index < searches; index++) {
      await controller.handle({ type: 'files.search', requestId: `f${String(index)}`, query: 'f' });
    }
    // f0.ts was the very first result: it is out by now; the last one is still in.
    await controller.handle(sendWith([refOf('f0.ts')]));
    expect(prompts).toHaveLength(0);
    await controller.handle(sendWith([refOf(`f${String(next - 1)}.ts`)]));
    expect(prompts).toHaveLength(1);
  });

  it('forwards a mention only when it points at the text it claims', async () => {
    const file = refOf('src/a.ts');
    const { api, prompts } = fakeApi({ findImpl: () => Promise.resolve(found('src/a.ts')) });
    const { controller } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 'f1', query: 'a' });
    const text = 'read @src/a.ts now';
    const mention = { start: 5, end: 14, text: '@src/a.ts' };
    await controller.handle(sendWith([{ ...file, mention }], text));
    await controller.handle(
      sendWith([{ ...file, mention: { start: 0, end: 9, text: '@src/a.ts' } }], text),
    );
    expect(prompts.map((prompt) => prompt.files)).toEqual([[{ ...file, mention }], [file]]);
  });

  // Issue #30, decisions Q1/Q2 of Sergio. Fake editor and fake `file.find`: they pin what the
  // controller does with a drop, not what a real VS Code puts in `resourceurls`.
  describe('dropped files and pasted images (issue #30)', () => {
    // Built with `refOf` (the `path` of the machine running the test), like the search results the
    // fake `file.find` maps: a literal Windows uri only matched on Windows (CI failed on Linux and
    // macOS, 23/10/2026).
    const A = refOf('src/a.ts');
    const IGNORED = refOf('.env');
    const skipped = { folders: 1, outside: 1, remote: 0, missing: 0 };
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64');
    const drop = (uris: string[]) => ({ type: 'attachments.drop', requestId: 'd1', uris }) as const;

    it('whitelists only the files the server also lists, and warns once with the count', async () => {
      const { editor, calls } = fakeEditor({
        dropped: { refs: [A, IGNORED], skipped },
      });
      const { api, prompts } = fakeApi({
        findImpl: (input) =>
          Promise.resolve(input.query === 'src/a.ts' ? found('src/a.ts') : found()),
      });
      const { controller, posted, logs } = setup(api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      await controller.handle(drop(['file:///c%3A/work/src/a.ts', 'file:///c%3A/work/.env']));
      expect(calls[0]?.[0]).toBe('droppedFiles');
      expect(posted).toContainEqual({ type: 'attachments.picked', requestId: 'd1', files: [A] });
      expect(posted).toContainEqual({
        type: 'notice',
        level: 'warning',
        error: {
          code: 'DroppedItemsSkipped',
          message:
            '3 dropped items were not added: folders, ignored files and files outside the workspace folder cannot be attached',
        },
      });
      expect(logs).toContain(
        'info: dropped files added: 1, skipped: 3 (1 folder(s), 1 outside, 0 remote, 0 missing, 1 ignored)',
      );
      expect(logs.join(' | ')).not.toContain('a.ts');
      await controller.handle(sendWith([A]));
      await controller.handle({ ...sendWith([IGNORED]), requestId: 'r2' });
      expect(prompts).toHaveLength(1);
      expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
    });

    it('refuses a drop with no server to verify against, and skips the check for the menu command', async () => {
      const { editor } = fakeEditor({
        dropped: { refs: [A], skipped: { ...skipped, folders: 0, outside: 0 } },
      });
      const { api, finds } = fakeApi();
      const { controller, posted } = setup(api, 'ses_old', editor);
      await controller.handle(drop(['file:///c%3A/work/src/a.ts']));
      const results = posted.filter((message) => message.type === 'request.result');
      expect(results).toHaveLength(1);
      expect(results[0]).toHaveProperty('error');
      expect(posted.map((message) => message.type)).not.toContain('attachments.picked');
      controller.onServerState(RUNNING);
      await controller.addToChat(['file:///c%3A/work/src/a.ts']);
      expect(finds).toEqual([]);
      expect(posted).toContainEqual({
        type: 'attachments.picked',
        requestId: 'menu-1',
        files: [A],
      });
    });

    it('answers a drop with no folder through request.result', async () => {
      const failure = Object.assign(
        new Error('Only files inside the workspace folder can be added'),
        {
          name: 'OutsideWorkspace',
        },
      );
      const { editor } = fakeEditor({ failWith: failure });
      const { controller, posted } = setup(fakeApi().api, undefined, editor);
      controller.onServerState(RUNNING);
      await controller.handle(drop(['file:///c%3A/other/a.ts']));
      expect(posted.at(-1)).toMatchObject({ error: { code: 'OutsideWorkspace' } });
      expect(posted.map((m) => m.type)).not.toContain('attachments.picked');
    });

    it('keeps a pasted image in memory and sends it as a data URL without a mention', async () => {
      const { api, prompts } = fakeApi();
      const { controller, posted, logs } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle({
        type: 'attachments.image',
        requestId: 'i1',
        mime: 'image/png',
        data: PNG,
      });
      const ref = { uri: 'pasted-image:1', name: 'Pasted image 1' };
      expect(posted.slice(-2)).toEqual([
        { type: 'attachments.picked', requestId: 'i1', files: [ref] },
        { type: 'request.result', requestId: 'i1' },
      ]);
      expect(logs).toContain('info: image added: image/png, 0 KiB');
      await controller.handle(sendWith([ref]));
      expect(prompts[0]?.files).toEqual([
        { uri: `data:image/png;base64,${PNG}`, name: 'Pasted image 1' },
      ]);
      // Accepted: the host forgot it, so a second send of the same chip is refused.
      await controller.handle({ ...sendWith([ref]), requestId: 'r2' });
      expect(prompts).toHaveLength(1);
      expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
    });

    // Review of 23/10/2026 (B2): with the chat hidden the provider drops every post, so the chips of
    // the Explorer command were lost. Fake `view.ready`: it models the provider's condition.
    it('keeps the Explorer command chips for a hidden chat and delivers them after the next ready', async () => {
      const { editor } = fakeEditor({
        dropped: { refs: [A], skipped: { ...skipped, folders: 0, outside: 0 } },
      });
      const { controller, posted, view } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      view.ready = false;
      await controller.addToChat(['file:///c%3A/work/src/a.ts']);
      expect(posted.map((m) => m.type)).not.toContain('attachments.picked');
      view.ready = true;
      await controller.onWebviewReady();
      const types = posted.map((m) => m.type);
      expect(posted.at(-1)).toEqual({
        type: 'attachments.picked',
        requestId: 'menu-1',
        files: [A],
      });
      expect(types.indexOf('snapshot')).toBeLessThan(types.indexOf('attachments.picked'));
      // Delivered once: a later ready does not bring the chip back.
      const before = posted.length;
      await controller.onWebviewReady();
      expect(posted.slice(before).map((m) => m.type)).not.toContain('attachments.picked');
    });

    // Review-2 of 23/10/2026 (W7): the view can hide again during the resync of a `ready`; the kept
    // chips must wait for the next one instead of being posted into a provider that drops them.
    it('keeps the Explorer command chips when the chat hides again before they go out', async () => {
      const { editor } = fakeEditor({
        dropped: { refs: [A], skipped: { ...skipped, folders: 1, outside: 0 } },
      });
      const { controller, posted, view } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      view.ready = false;
      await controller.addToChat(['file:///c%3A/work/src/a.ts', 'file:///c%3A/work/src']);
      // A `ready` arrives but the view is hidden again by the time the kept chips go out.
      await controller.onWebviewReady();
      expect(posted.map((m) => m.type)).not.toContain('attachments.picked');
      view.ready = true;
      await controller.onWebviewReady();
      expect(posted.filter((m) => m.type === 'attachments.picked')).toHaveLength(1);
      // The command has its own notice: it neither drops nor filters ignored files.
      expect(posted.find((m) => m.type === 'notice')).toMatchObject({
        error: {
          code: 'DroppedItemsSkipped',
          message:
            '1 selected item was not added: folders and files outside the workspace folder cannot be attached',
        },
      });
    });

    it('frees a pasted image when the webview forgets it, and ignores a uri it never issued', async () => {
      const { api, prompts } = fakeApi();
      const { controller, posted } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle({
        type: 'attachments.image',
        requestId: 'i1',
        mime: 'image/png',
        data: PNG,
      });
      const ref = { uri: 'pasted-image:1', name: 'Pasted image 1' };
      await controller.handle({ type: 'attachments.forget', uri: 'pasted-image:77' });
      await controller.handle({ type: 'attachments.forget', uri: 'file:///C:/work/src/a.ts' });
      await controller.handle({ type: 'attachments.forget', uri: ref.uri });
      await controller.handle(sendWith([ref]));
      expect(prompts).toHaveLength(0);
      expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
    });

    it('refuses an image whose bytes are not the declared type and an invented pasted-image uri', async () => {
      const { api, prompts } = fakeApi();
      const { controller, posted } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle({
        type: 'attachments.image',
        requestId: 'i1',
        mime: 'image/jpeg',
        data: PNG,
      });
      expect(posted.at(-1)).toEqual({
        type: 'request.result',
        requestId: 'i1',
        error: {
          code: 'UnsupportedImage',
          message: 'Only PNG, JPEG, GIF and WebP images can be attached',
        },
      });
      await controller.handle(sendWith([{ uri: 'pasted-image:99', name: 'x' }]));
      expect(prompts).toHaveLength(0);
      expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
    });
  });

  it('adds the editor context to the whitelist and answers like the file picker', async () => {
    const refs = [{ uri: 'file:///C:/work/src/a.ts?start=2&end=3', name: 'src/a.ts#2-3' }];
    const { editor, calls } = fakeEditor({ context: { refs, ranged: 1, unsaved: false } });
    const { api, prompts } = fakeApi();
    const { controller, posted, logs } = setup(api, 'ses_old', editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'attachments.fromEditor', requestId: 'e1' });
    expect(calls).toEqual([['editorContext', 'C:\\work']]);
    expect(posted.slice(-2)).toEqual([
      { type: 'attachments.picked', requestId: 'e1', files: refs },
      { type: 'request.result', requestId: 'e1' },
    ]);
    expect(logs).toContain('info: editor context added: 0 file(s), 1 selection(s)');
    await controller.handle(sendWith(refs));
    expect(prompts).toHaveLength(1);
  });

  it('warns that the model reads the saved version when the buffer is dirty', async () => {
    const refs = [{ uri: 'file:///C:/work/src/a.ts', name: 'src/a.ts' }];
    const { editor } = fakeEditor({ context: { refs, ranged: 0, unsaved: true } });
    const { controller, posted, logs } = setup(fakeApi().api, undefined, editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'attachments.fromEditor', requestId: 'e1' });
    expect(posted).toContainEqual({
      type: 'notice',
      level: 'warning',
      error: {
        code: 'UnsavedChanges',
        message: 'Unsaved changes: the model reads the saved version',
      },
    });
    // The file still attaches, and the log has counts only.
    expect(posted).toContainEqual({ type: 'attachments.picked', requestId: 'e1', files: refs });
    expect(logs).toContain('info: editor context added: 1 file(s), 0 selection(s)');
    expect(logs.join(' | ')).not.toContain('src/a.ts');
  });

  it('answers a failing editor context through request.result and attaches nothing', async () => {
    const failure = Object.assign(new Error('Save the file first'), { name: 'NoFileOnDisk' });
    const { editor } = fakeEditor({ failWith: failure });
    const { controller, posted } = setup(fakeApi().api, undefined, editor);
    await controller.handle({ type: 'attachments.fromEditor', requestId: 'e1' });
    expect(posted).toEqual([
      {
        type: 'request.result',
        requestId: 'e1',
        error: { code: 'NoFileOnDisk', message: 'Save the file first' },
      },
    ]);
  });

  // Decision W2 of Sergio (22/10/2026). The editor side refuses a file outside the served folder
  // (the fake stands for it, `isInServedFolder` is unit-tested in `fileMentions.test.ts`); the
  // controller must then leave the whitelist alone, or `prompt.send` would take a `uri` the user
  // never attached. The fake's error is a hand-made copy of the real one.
  it('whitelists nothing when the editor refuses a file outside the served folder', async () => {
    const outside = Object.assign(
      new Error('Only files inside the workspace folder can be added'),
      {
        name: 'OutsideWorkspace',
      },
    );
    const { editor, calls } = fakeEditor({ failWith: outside });
    const { api, calls: apiCalls } = fakeApi();
    const { controller, posted } = setup(api, 'ses_old', editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'attachments.fromEditor', requestId: 'e1' });
    expect(calls).toEqual([['editorContext', 'C:\\work']]);
    expect(posted.at(-1)).toEqual({
      type: 'request.result',
      requestId: 'e1',
      error: {
        code: 'OutsideWorkspace',
        message: 'Only files inside the workspace folder can be added',
      },
    });
    expect(posted.map((message) => message.type)).not.toContain('attachments.picked');
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'look',
      delivery: 'queue',
      files: [{ uri: 'file:///C:/Users/me/.ssh/config', name: 'config' }],
    });
    expect(apiCalls).not.toContain('session.prompt');
    expect(posted.at(-1)).toMatchObject({ error: { code: 'AttachmentRejected' } });
  });

  // Issue #36 (Explain / Fix from the context menus). Protects: the prompt is the approved text with
  // the references of the editor or the Explorer, the references join the `prompt.send` whitelist,
  // a refusal composes and whitelists nothing, a dirty buffer goes to the box with the existing
  // notice, a hidden chat gets the message after its next `ready`, and the log has counts only.
  // The editor, the diagnostics and the Explorer are FAKES (`fakeEditor`): that the real menu hands
  // the right `Uri` is what the integration check "reads the editor of the clicked document, not the
  // active one" and the `test:visual` check "C3 Explain from the editor sends ..." ran.
  describe('composeFromEditor and composeFromFiles (issue #36)', () => {
    const SEL = refOf('src/a.ts#2-3');
    const composes = (posted: HostToWebview[]) => posted.filter((m) => m.type === 'prompt.compose');

    it('composes Explain for a selection, whitelists it and logs counts only', async () => {
      const { editor, calls } = fakeEditor({ context: { refs: [SEL], ranged: 1, unsaved: false } });
      const { api, prompts } = fakeApi();
      const { controller, posted, logs } = setup(api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      const outcome = await controller.composeFromEditor('explain', 'file:///C:/work/src/a.ts');
      expect(outcome).toEqual({ status: 'composed' });
      expect(calls).toEqual([
        ['editorContext', 'C:\\work', { uri: 'file:///C:/work/src/a.ts', diagnostics: false }],
      ]);
      expect(composes(posted)).toEqual([
        {
          type: 'prompt.compose',
          text: 'Explain what @src/a.ts#2-3 does.',
          files: [SEL],
          send: true,
        },
      ]);
      expect(logs).toContain('info: context action explain: 0 file(s), 1 selection(s)');
      expect(logs.join(' | ')).not.toContain('src/a.ts');
      await controller.handle(sendWith([SEL]));
      expect(prompts).toHaveLength(1);
    });

    // Protects the editor entry "Add to OpenCode Chat": chips only (no compose), whitelisted, kept
    // for a hidden chat, and a refusal returned for the native warning. Fake editor.
    it('addEditorToChat attaches the chips without composing, and rejects a refusal', async () => {
      const { editor, calls } = fakeEditor({ context: { refs: [SEL], ranged: 1, unsaved: true } });
      const { api, prompts } = fakeApi();
      const { controller, posted, logs } = setup(api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      const outcome = await controller.addEditorToChat('file:///C:/work/src/a.ts');
      expect(outcome).toEqual({ status: 'composed' });
      expect(calls).toEqual([['editorContext', 'C:\\work', { uri: 'file:///C:/work/src/a.ts' }]]);
      expect(composes(posted)).toEqual([]);
      expect(posted).toContainEqual({
        type: 'attachments.picked',
        requestId: 'menu-1',
        files: [SEL],
      });
      expect(posted).toContainEqual({
        type: 'notice',
        level: 'warning',
        error: {
          code: 'UnsavedChanges',
          message: 'Unsaved changes: the model reads the saved version',
        },
      });
      expect(logs).toContain('info: context action add: 0 file(s), 1 selection(s)');
      await controller.handle(sendWith([SEL]));
      expect(prompts).toHaveLength(1);

      const failure = Object.assign(new Error('Save the file first'), { name: 'NoFileOnDisk' });
      const refused = setup(fakeApi().api, 'ses_old', fakeEditor({ failWith: failure }).editor);
      refused.controller.onServerState(RUNNING);
      expect(await refused.controller.addEditorToChat()).toEqual({
        status: 'rejected',
        error: { code: 'NoFileOnDisk', message: 'Save the file first' },
      });
      expect(refused.logs).toContain('warn: context action add: refused (NoFileOnDisk)');
    });

    it('asks for diagnostics on Fix and prints them in the prompt', async () => {
      const { editor, calls } = fakeEditor({
        context: {
          refs: [refOf('src/a.ts')],
          ranged: 0,
          unsaved: false,
          diagnostics: [{ line: 12, message: "Cannot find name 'x'.", source: 'ts', code: '2304' }],
        },
      });
      const { controller, posted } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      await controller.composeFromEditor('fix');
      expect(calls).toEqual([['editorContext', 'C:\\work', { diagnostics: true }]]);
      expect(composes(posted)).toMatchObject([
        {
          text: "Fix the problems in @src/a.ts.\n\nProblems reported by VS Code:\n- Line 12: Cannot find name 'x'. (ts 2304)",
          send: true,
        },
      ]);
    });

    it('does not send a dirty buffer: it goes to the box with the existing notice', async () => {
      const { editor } = fakeEditor({
        context: { refs: [refOf('src/a.ts')], ranged: 0, unsaved: true },
      });
      const { controller, posted, logs } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      await controller.composeFromEditor('explain');
      expect(composes(posted)).toMatchObject([{ send: false }]);
      expect(posted).toContainEqual({
        type: 'notice',
        level: 'warning',
        error: {
          code: 'UnsavedChanges',
          message: 'Unsaved changes: the model reads the saved version',
        },
      });
      expect(logs).toContain(
        'warn: context action explain: the buffer has unsaved changes, the prompt goes to the box',
      );
    });

    it('rejects, composes and whitelists nothing when the editor refuses', async () => {
      const failure = Object.assign(new Error('Save the file first'), { name: 'NoFileOnDisk' });
      const { editor } = fakeEditor({ failWith: failure });
      const { api, calls: apiCalls } = fakeApi();
      const { controller, posted, logs } = setup(api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      const outcome = await controller.composeFromEditor('fix');
      expect(outcome).toEqual({
        status: 'rejected',
        error: { code: 'NoFileOnDisk', message: 'Save the file first' },
      });
      expect(composes(posted)).toEqual([]);
      expect(logs).toContain('warn: context action fix: refused (NoFileOnDisk)');
      await controller.handle(sendWith([SEL]));
      expect(apiCalls).not.toContain('session.prompt');
    });

    it('keeps the compose of a hidden chat for the next ready and then hands the keyboard back', async () => {
      const { editor } = fakeEditor({ context: { refs: [SEL], ranged: 1, unsaved: false } });
      const { controller, posted, view, viewFocuses } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      view.ready = false;
      await controller.composeFromEditor('explain');
      expect(composes(posted)).toEqual([]);
      view.ready = true;
      await controller.onWebviewReady();
      const types = posted.map((m) => m.type);
      expect(types.indexOf('prompt.compose')).toBeGreaterThan(types.lastIndexOf('snapshot'));
      expect(viewFocuses.count).toBe(1);
    });

    it('composes ONE prompt for the valid Explorer files and counts what it skipped', async () => {
      const A = refOf('src/a.ts');
      const B = refOf('src/b.ts');
      const { editor, calls } = fakeEditor({
        dropped: { refs: [A, B], skipped: { folders: 1, outside: 1, remote: 0, missing: 1 } },
      });
      const { api, prompts } = fakeApi();
      const { controller, posted, logs } = setup(api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      const outcome = await controller.composeFromFiles('explain', ['file:///c%3A/work/src/a.ts']);
      expect(outcome).toEqual({ status: 'composed' });
      expect(calls).toEqual([['droppedFiles', 'C:\\work', ['file:///c%3A/work/src/a.ts']]]);
      expect(composes(posted)).toEqual([
        {
          type: 'prompt.compose',
          text: 'Explain what @src/a.ts and @src/b.ts do.',
          files: [A, B],
          send: true,
        },
      ]);
      expect(posted).toContainEqual({
        type: 'notice',
        level: 'warning',
        error: {
          code: 'DroppedItemsSkipped',
          message:
            '3 selected items were not added: folders and files outside the workspace folder cannot be attached',
        },
      });
      expect(logs).toContain('info: context action explain: 2 file(s), 0 selection(s)');
      expect(logs).toContain(
        'info: context action explain: skipped 3 (1 folder(s), 1 outside, 0 remote, 1 missing)',
      );
      await controller.handle(sendWith([A, B]));
      expect(prompts).toHaveLength(1);
    });

    it('shows only the notice when the Explorer selection has nothing valid', async () => {
      const { editor } = fakeEditor({
        dropped: { refs: [], skipped: { folders: 1, outside: 0, remote: 0, missing: 0 } },
      });
      const { controller, posted } = setup(fakeApi().api, 'ses_old', editor);
      controller.onServerState(RUNNING);
      const outcome = await controller.composeFromFiles('explain', ['file:///c%3A/work/src']);
      expect(outcome).toEqual({ status: 'notified' });
      expect(composes(posted)).toEqual([]);
      expect(posted).toContainEqual({
        type: 'notice',
        level: 'warning',
        error: {
          code: 'DroppedItemsSkipped',
          message:
            '1 selected item was not added: folders and files outside the workspace folder cannot be attached',
        },
      });
    });

    it('rejects an Explorer selection when the editor side refuses it', async () => {
      const failure = Object.assign(
        new Error('Only files inside the workspace folder can be added'),
        { name: 'OutsideWorkspace' },
      );
      const { editor } = fakeEditor({ failWith: failure });
      const { controller, posted } = setup(fakeApi().api, undefined, editor);
      const outcome = await controller.composeFromFiles('explain', ['file:///c%3A/x/a.ts']);
      expect(outcome).toMatchObject({ status: 'rejected', error: { code: 'OutsideWorkspace' } });
      expect(composes(posted)).toEqual([]);
    });
  });

  it('opens a chip against the folder the server serves', async () => {
    const { editor, calls } = fakeEditor();
    const { controller } = setup(fakeApi().api, undefined, editor);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'editor.open', path: 'file:///C:/work/src/a.ts', line: 2 });
    expect(calls).toEqual([['open', 'file:///C:/work/src/a.ts', 2, undefined, 'C:\\work']]);
  });
});

/** Feeds one stream event (built from JSON like it arrives) to the controller under test. */
function emit(
  streams: Array<{ options: EventStreamOptions<V2Event> }>,
  type: string,
  data: object,
): void {
  streams[0]?.options.onEvent(
    wire<V2Event>(JSON.stringify({ id: `evt_${type}`, created: 5, type, data })),
  );
}

/** The summaries of the last call to the attention feature. */
const lastAttention = (calls: Array<readonly PendingSummary[]>): string[] =>
  (calls.at(-1) ?? []).map((item) => item.id);

describe('pending requests of the location (issues #18/#44)', () => {
  it('publishes the permissions and forms of the WHOLE location, not only of the open session', async () => {
    const { api, calls } = fakeApi({
      permissions: [permissionRequest('per_1', 'ses_child')],
      forms: [questionForm('frm_1', 'ses_other')],
    });
    const { controller, snapshots, attentionCalls } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    const requests = snapshots().at(-1)?.requests;
    expect(requests?.permissions.map((p) => [p.id, p.sessionID])).toEqual([['per_1', 'ses_child']]);
    expect(requests?.forms.map((f) => [f.id, f.sessionID, f.kind])).toEqual([
      ['frm_1', 'ses_other', 'question'],
    ]);
    expect(calls).toContain('permission.request.list');
    expect(calls).toContain('form.list');
    expect(lastAttention(attentionCalls)).toEqual(['per_1', 'frm_1']);
  });

  it('forwards an ask of ANOTHER session to the webview and to the attention feature, then its resolution', () => {
    const { api } = fakeApi();
    const { controller, streams, posted, attentionCalls, logs } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    emit(streams, 'permission.asked', {
      id: 'per_9',
      sessionID: 'ses_child',
      action: 'read',
      resources: ['SECRET-RESOURCE-.env'],
      save: ['*'],
    });
    expect(posted.at(-1)).toMatchObject({
      type: 'permission.asked',
      permission: { id: 'per_9', sessionID: 'ses_child' },
    });
    expect(lastAttention(attentionCalls)).toEqual(['per_9']);
    expect(logs).toContain('info: permission asked per_9 for ses_child (read)');

    emit(streams, 'permission.replied', {
      sessionID: 'ses_child',
      requestID: 'per_9',
      reply: 'once',
    });
    expect(posted.at(-1)).toMatchObject({ type: 'permission.resolved', permissionID: 'per_9' });
    expect(lastAttention(attentionCalls)).toEqual([]);
    expect(logs).toContain('info: permission per_9 resolved: once');
    // The resources can be shell commands with secrets: they never reach the log.
    expect(logs.join(' | ')).not.toContain('SECRET-RESOURCE');
  });

  it('forms: asked, resolved and logged with their stable lines', () => {
    const { api } = fakeApi();
    const { controller, streams, posted, attentionCalls, logs } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    emit(streams, 'form.created', { form: questionForm('frm_1', 'ses_child') });
    expect(posted.at(-1)).toMatchObject({ type: 'form.asked', form: { id: 'frm_1' } });
    expect(lastAttention(attentionCalls)).toEqual(['frm_1']);
    expect(logs).toContain('info: form asked frm_1 for ses_child');
    emit(streams, 'form.replied', { id: 'frm_1', sessionID: 'ses_child', answer: {} });
    expect(lastAttention(attentionCalls)).toEqual([]);
    expect(logs).toContain('info: form frm_1 resolved: answered');
  });

  it('a repeated ask neither repeats the log nor wakes the attention feature again', () => {
    const { api } = fakeApi();
    const { controller, streams, attentionCalls, logs } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    const ask = { id: 'per_9', sessionID: 'ses_1', action: 'edit', resources: ['a'], save: [] };
    emit(streams, 'permission.asked', ask);
    emit(streams, 'permission.asked', ask);
    expect(attentionCalls).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith('info: permission asked'))).toHaveLength(1);
  });

  it('keeps in the snapshot a request the stream announced while REST was being read, and drops one it resolved', async () => {
    let release: (value: { data: SessionInfo[]; cursor: object }) => void = () => undefined;
    const { api } = fakeApi({
      permissions: [permissionRequest('per_old')],
      listImpl: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const { controller, streams, snapshots } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    const pending = controller.resync();
    await flush();
    // REST listed per_old before it was answered, and did not know per_new yet.
    emit(streams, 'permission.replied', {
      sessionID: 'ses_old',
      requestID: 'per_old',
      reply: 'once',
    });
    emit(streams, 'permission.asked', {
      id: 'per_new',
      sessionID: 'ses_old',
      action: 'edit',
      resources: ['a'],
      save: [],
    });
    release({ data: [sessionInfo('ses_old')], cursor: {} });
    await pending;
    expect(
      snapshots()
        .at(-1)
        ?.requests.permissions.map((p) => p.id),
    ).toEqual(['per_new']);
  });

  it('resyncs on an interrupt of a session that had requests, and clears the ones REST no longer lists', async () => {
    const options: Parameters<typeof fakeApi>[0] = { permissions: [permissionRequest('per_1')] };
    const { api, calls } = fakeApi(options);
    const { controller, streams, snapshots, attentionCalls } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(lastAttention(attentionCalls)).toEqual(['per_1']);
    const before = calls.filter((c) => c === 'session.list').length;

    // The server deletes the pending permission on interrupt and publishes NO permission.replied.
    options.permissions = [];
    emit(streams, 'session.execution.interrupted', { sessionID: 'ses_old', reason: 'user' });
    await flush();
    expect(calls.filter((c) => c === 'session.list').length).toBe(before + 1);
    expect(snapshots().at(-1)?.requests.permissions).toEqual([]);
    expect(lastAttention(attentionCalls)).toEqual([]);
  });

  it('also resyncs when the turn failed, but not for a session with no requests', async () => {
    const { api, calls } = fakeApi({ permissions: [permissionRequest('per_1', 'ses_old')] });
    const { controller, streams } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    const base = calls.filter((c) => c === 'session.list').length;
    emit(streams, 'session.execution.interrupted', { sessionID: 'ses_unrelated', reason: 'user' });
    await flush();
    expect(calls.filter((c) => c === 'session.list').length).toBe(base);
    emit(streams, 'session.execution.failed', {
      sessionID: 'ses_old',
      error: { type: 'provider.no-route', message: 'x' },
    });
    await flush();
    expect(calls.filter((c) => c === 'session.list').length).toBe(base + 1);
  });

  it('forgets the requests when the server goes away (they died with it)', async () => {
    const { api } = fakeApi({ permissions: [permissionRequest('per_1')] });
    const { controller, attentionCalls } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    controller.onServerState({ kind: 'stopping' });
    expect(lastAttention(attentionCalls)).toEqual([]);
  });

  it('dispose tells the attention feature there is nothing pending', () => {
    const { controller, attentionCalls } = setup(fakeApi().api);
    controller.dispose();
    expect(attentionCalls.at(-1)).toEqual([]);
  });
});

describe('snapshot failures (W4)', () => {
  it('an unreachable server logs a warning and posts no error notice (the banner says it)', async () => {
    const { api } = fakeApi({
      // The real client rejects with `ClientError("Transport")`; the mapped code is `Transport`.
      listImpl: () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({ _tag: 'Transport', message: 'fetch failed' }),
    });
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(posted.some((m) => m.type === 'notice')).toBe(false);
    expect(logs.some((l) => l.startsWith('warn: snapshot failed (server unreachable)'))).toBe(true);
  });

  it('any other failure is still an error notice', async () => {
    const { api } = fakeApi({
      listImpl: () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        Promise.reject({ _tag: 'UnauthorizedError', message: 'no' }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(posted.at(-1)).toMatchObject({ type: 'notice', level: 'error' });
  });
});

describe('permission.reply', () => {
  const reply = (decision: 'once' | 'always' | 'reject', message?: string) =>
    ({
      type: 'permission.reply',
      requestId: 'r1',
      sessionID: 'ses_1',
      permissionID: 'per_1',
      decision,
      ...(message === undefined ? {} : { message }),
    }) as const;

  it('calls the client with requestID = permissionID and answers ok', async () => {
    const { api, permissionReplies } = fakeApi();
    const { controller, posted, logs, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission();
    await controller.handle(reply('once'));
    expect(permissionReplies).toEqual([
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'once' },
    ]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: permission reply sent for per_1 (once)');
  });

  it('sends the message only with a reject that has text', async () => {
    const { api, permissionReplies } = fakeApi();
    const { controller, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission();
    await controller.handle(reply('reject', "don't read secrets"));
    await controller.handle(reply('reject', '   '));
    await controller.handle(reply('reject'));
    await controller.handle(reply('once', 'ignored'));
    await controller.handle(reply('always', 'ignored'));
    expect(permissionReplies).toEqual([
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'reject', message: "don't read secrets" },
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'reject' },
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'reject' },
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'once' },
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'always' },
    ]);
  });

  it('answers a request that is gone with the error AND a fresh snapshot (the snapshot tells the truth)', async () => {
    const { api, calls } = fakeApi({
      replyError: { _tag: 'PermissionNotFoundError', message: 'gone', requestID: 'per_1' },
    });
    const { controller, posted, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission();
    await controller.handle(reply('once'));
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r1')).toMatchObject({
      error: { code: 'PermissionNotFoundError' },
    });
    expect(calls).toContain('session.list');
  });

  // W3 of the review: the host checks the webview's answer against its own registry.
  it('refuses an id the host does not know, without calling the server, and resyncs', async () => {
    const { api, calls, permissionReplies } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(reply('once'));
    expect(permissionReplies).toEqual([]);
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r1')).toMatchObject({
      error: { code: 'RequestNotPending' },
    });
    expect(calls).toContain('session.list');
  });

  it('refuses a reply whose session is not the one the request belongs to', async () => {
    const { api, permissionReplies } = fakeApi();
    const { controller, posted, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission('per_1', 'ses_other');
    await controller.handle(reply('once')); // reply() says ses_1
    expect(permissionReplies).toEqual([]);
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r1')).toMatchObject({
      error: { code: 'RequestNotPending' },
    });
  });

  it('refuses always for a request with no save rules, but accepts once', async () => {
    const { api, permissionReplies } = fakeApi();
    const { controller, posted, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission('per_1', 'ses_1', []);
    await controller.handle(reply('always'));
    expect(permissionReplies).toEqual([]);
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r1')).toMatchObject({
      error: { code: 'AlwaysNotAvailable' },
    });
    await controller.handle(reply('once'));
    expect(permissionReplies).toEqual([
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'once' },
    ]);
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle(reply('once'));
    expect(posted.at(-1)).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });

  it('the notification path returns undefined on success and a scrubbed error on failure, posting no result', async () => {
    const ok = fakeApi();
    const first = setup(ok.api);
    first.controller.onServerState(RUNNING);
    first.seedPermission();
    await expect(
      first.controller.replyPermission('ses_1', 'per_1', 'once'),
    ).resolves.toBeUndefined();
    expect(ok.permissionReplies).toEqual([
      { sessionID: 'ses_1', requestID: 'per_1', decision: 'once' },
    ]);
    expect(first.posted.some((m) => m.type === 'request.result')).toBe(false);

    const bad = fakeApi({
      replyError: { _tag: 'PermissionNotFoundError', message: `gone at ${SERVER.url}` },
    });
    const second = setup(bad.api);
    second.controller.onServerState(RUNNING);
    second.seedPermission();
    const info = await second.controller.replyPermission('ses_1', 'per_1', 'reject');
    expect(info).toMatchObject({ code: 'PermissionNotFoundError' });
    expect(JSON.stringify(info)).not.toContain('43211');
    expect(bad.calls).toContain('session.list');
  });
});

describe('form.reply and form.cancel', () => {
  it('replies with the exact answer and never logs it', async () => {
    const { api, formReplies } = fakeApi();
    const { controller, posted, logs, seedForm } = setup(api);
    controller.onServerState(RUNNING);
    seedForm();
    await controller.handle({
      type: 'form.reply',
      requestId: 'r1',
      sessionID: 'ses_1',
      formID: 'frm_1',
      answer: { q0: 'TOP-SECRET-ANSWER', q1: ['a', 'b'] },
    });
    expect(formReplies).toEqual([
      { sessionID: 'ses_1', formID: 'frm_1', answer: { q0: 'TOP-SECRET-ANSWER', q1: ['a', 'b'] } },
    ]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: form reply sent for frm_1');
    expect(logs.join(' | ')).not.toContain('TOP-SECRET-ANSWER');
  });

  it('cancels without a message by default, with one when it has text, and drops a blank one', async () => {
    const { api, formCancels } = fakeApi();
    const { controller, logs, seedForm } = setup(api);
    controller.onServerState(RUNNING);
    seedForm();
    const cancel = (message?: string) =>
      controller.handle({
        type: 'form.cancel',
        requestId: 'r1',
        sessionID: 'ses_1',
        formID: 'frm_1',
        ...(message === undefined ? {} : { message }),
      });
    await cancel();
    await cancel('  ');
    await cancel('in my own words');
    expect(formCancels).toEqual([
      { sessionID: 'ses_1', formID: 'frm_1' },
      { sessionID: 'ses_1', formID: 'frm_1' },
      { sessionID: 'ses_1', formID: 'frm_1', message: 'in my own words' },
    ]);
    expect(logs).toContain('info: form cancel sent for frm_1');
    expect(logs.join(' | ')).not.toContain('in my own words');
  });

  it('an already settled form resyncs; an invalid answer does NOT (the card must stay open)', async () => {
    const settled = fakeApi({ replyError: { _tag: 'FormAlreadySettledError', message: 'late' } });
    const first = setup(settled.api);
    first.controller.onServerState(RUNNING);
    first.seedForm();
    await first.controller.handle({
      type: 'form.reply',
      requestId: 'r1',
      sessionID: 'ses_1',
      formID: 'frm_1',
      answer: { q0: 'A' },
    });
    expect(settled.calls).toContain('session.list');

    const invalid = fakeApi({
      replyError: { _tag: 'FormInvalidAnswerError', message: 'q0 is required' },
    });
    const second = setup(invalid.api);
    second.controller.onServerState(RUNNING);
    second.seedForm();
    await second.controller.handle({
      type: 'form.reply',
      requestId: 'r2',
      sessionID: 'ses_1',
      formID: 'frm_1',
      answer: {},
    });
    expect(invalid.calls).not.toContain('session.list');
    expect(second.posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'r2',
      error: { code: 'FormInvalidAnswerError', message: 'q0 is required' },
    });
  });

  it('a cancel of a form that no longer exists resyncs', async () => {
    const { api, calls } = fakeApi({ replyError: { _tag: 'FormNotFoundError', message: 'gone' } });
    const { controller, seedForm } = setup(api);
    controller.onServerState(RUNNING);
    seedForm('f', 's');
    await controller.handle({ type: 'form.cancel', requestId: 'r1', sessionID: 's', formID: 'f' });
    expect(calls).toContain('session.list');
  });

  it('refuses a form id or session the host does not know, without calling the server', async () => {
    const { api, formReplies, formCancels } = fakeApi();
    const { controller, posted, seedForm } = setup(api);
    controller.onServerState(RUNNING);
    seedForm('frm_1', 'ses_1');
    await controller.handle({
      type: 'form.reply',
      requestId: 'r1',
      sessionID: 'ses_1',
      formID: 'frm_unknown',
      answer: { q0: 'A' },
    });
    await controller.handle({
      type: 'form.cancel',
      requestId: 'r2',
      sessionID: 'ses_other',
      formID: 'frm_1',
    });
    expect(formReplies).toEqual([]);
    expect(formCancels).toEqual([]);
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r1')).toMatchObject({
      error: { code: 'RequestNotPending' },
    });
    expect(posted.find((m) => m.type === 'request.result' && m.requestId === 'r2')).toMatchObject({
      error: { code: 'RequestNotPending' },
    });
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'form.cancel', requestId: 'r1', sessionID: 's', formID: 'f' });
    expect(posted.at(-1)).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });
});

describe('permissions.manage (saved permissions)', () => {
  const saved = [
    wire<PermissionSavedInfo>(
      '{"id":"sp_1","projectID":"p","action":"read","resource":"*","time":{"created":1000,"updated":1000}}',
    ),
    wire<PermissionSavedInfo>(
      '{"id":"sp_2","projectID":"p","action":"edit","resource":"src/*","time":{"created":2000,"updated":2000}}',
    ),
  ];

  // The notice picks the singular or plural text by the count (E11-i18n phase 4a): one rule
  // revoked reads "Revoked 1 saved permission" (it used to say "permission(s)"); the log line keeps
  // its "(s)" because logs are not translated.
  it('lists the rules, revokes the ones the picker returns and reports how many', async () => {
    const { api, removed } = fakeApi({ saved });
    const { controller, picked, posted, logs } = setup(api, undefined, undefined, () =>
      Promise.resolve(['sp_2']),
    );
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'permissions.manage' });
    expect(picked[0]).toEqual([
      { id: 'sp_1', action: 'read', resource: '*', createdAt: 1000 },
      { id: 'sp_2', action: 'edit', resource: 'src/*', createdAt: 2000 },
    ]);
    expect(removed).toEqual(['sp_2']);
    expect(posted.at(-1)).toMatchObject({
      type: 'notice',
      level: 'info',
      error: { message: 'Revoked 1 saved permission' },
    });
    expect(logs).toContain('info: revoked 1 saved permission(s)');
  });

  it('removes nothing and says nothing when the picker is dismissed', async () => {
    const { api, removed } = fakeApi({ saved });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'permissions.manage' });
    expect(removed).toEqual([]);
    expect(posted.some((m) => m.type === 'notice')).toBe(false);
  });

  it('says so when the project has no saved permissions, without opening the picker', async () => {
    const { api } = fakeApi({ saved: [] });
    const { controller, picked, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'permissions.manage' });
    expect(picked).toEqual([]);
    expect(posted.at(-1)).toMatchObject({
      type: 'notice',
      level: 'info',
      error: { code: 'NoSavedPermissions' },
    });
  });

  it('reports a failed removal as a scrubbed warning', async () => {
    const { api } = fakeApi({
      saved,
      removeError: { _tag: 'UnauthorizedError', message: `no at ${SERVER.url}` },
    });
    const { controller, posted } = setup(api, undefined, undefined, () =>
      Promise.resolve(['sp_1']),
    );
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'permissions.manage' });
    const notice = posted.at(-1);
    expect(notice).toMatchObject({
      type: 'notice',
      level: 'warning',
      error: { code: 'UnauthorizedError' },
    });
    expect(JSON.stringify(notice)).not.toContain('43211');
  });

  it('warns when there is no server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'permissions.manage' });
    expect(posted.at(-1)).toMatchObject({ type: 'notice', level: 'warning' });
  });
});

describe('server commands, reconnecting banner and per-folder memory (issue #10)', () => {
  it('forwards server.restart and logs.show to the server commands', async () => {
    const { controller, serverCalls } = setup(fakeApi().api);
    await controller.handle({ type: 'server.restart' });
    await controller.handle({ type: 'logs.show' });
    expect(serverCalls).toEqual(['restart', 'showLogs']);
  });

  // E2 (issue #85). Fake `deps.setup`: it records the call; what each one does in VS Code is
  // `setupActions.ts`, which has no unit test (only Choose binary… was driven in a real window by
  // `test:visual`; the rest is UNVERIFIED, see its header).
  it('forwards each setup.action to its command of deps.setup', async () => {
    const { controller, setupCalls } = setup(fakeApi().api);
    for (const action of [
      'binary.choose',
      'binary.settings',
      'server.settings',
      'server.password',
      'install.guide',
      'folder.open',
    ] as const) {
      await controller.handle({ type: 'setup.action', action });
    }
    expect(setupCalls).toEqual([
      'binary.choose',
      'binary.settings',
      'server.settings',
      'server.password',
      'install.guide',
      'folder.open',
    ]);
  });

  // Issue #86. Provenance: FABRICATED dialog and setting (a recording double); the real dialog
  // and the real order of `setup.binary` against `connection.state` are driven by `test:visual`
  // step 0 ("Checking…" with the chosen path, then back after a cancel).
  it('answers a cancelled dialog with setup.binary cancelled and writes nothing', async () => {
    const { controller, posted, setupCalls, logs } = setup(fakeApi().api);
    await controller.handle({ type: 'setup.action', action: 'binary.choose' });
    expect(posted.filter((m) => m.type === 'setup.binary')).toEqual([
      { type: 'setup.binary', outcome: 'cancelled' },
    ]);
    expect(setupCalls).toEqual(['binary.choose']);
    expect(logs).toContain('info: binary choice: cancelled');
  });

  it('posts setup.binary chosen BEFORE it writes the setting, and never logs the path', async () => {
    const { controller, posted, setupCalls, binary, logs } = setup(fakeApi().api);
    binary.picked = '/opt/secret-user/opencode';
    await controller.handle({ type: 'setup.action', action: 'binary.choose' });
    expect(setupCalls).toEqual(['binary.choose', 'binary.write:/opt/secret-user/opencode']);
    const chosenAt = posted.findIndex((m) => m.type === 'setup.binary');
    expect(posted[chosenAt]).toEqual({
      type: 'setup.binary',
      outcome: 'chosen',
      path: '/opt/secret-user/opencode',
    });
    expect(binary.postedAtWrite).toBeGreaterThan(chosenAt);
    expect(logs.join('\n')).not.toContain('secret-user');
  });

  it('re-runs the detection instead of writing when the pick equals the setting', async () => {
    const { controller, posted, setupCalls, binary } = setup(fakeApi().api);
    binary.picked = '/opt/opencode';
    binary.current = '/opt/opencode';
    await controller.handle({ type: 'setup.action', action: 'binary.choose' });
    expect(setupCalls).toEqual(['binary.choose', 'binary.redetect']);
    expect(posted.filter((m) => m.type === 'setup.binary')).toEqual([
      { type: 'setup.binary', outcome: 'chosen', path: '/opt/opencode' },
    ]);
  });

  it('turns a failed write into setup.binary failed plus a warning notice, without throwing', async () => {
    const { controller, posted, binary, logs } = setup(fakeApi().api);
    binary.picked = '/opt/opencode';
    binary.writeError = new Error('could not write the setting');
    await controller.handle({ type: 'setup.action', action: 'binary.choose' });
    expect(posted.filter((m) => m.type === 'setup.binary')).toEqual([
      { type: 'setup.binary', outcome: 'chosen', path: '/opt/opencode' },
      { type: 'setup.binary', outcome: 'failed' },
    ]);
    expect(posted.at(-1)).toMatchObject({
      type: 'notice',
      level: 'warning',
      error: { message: 'could not write the setting' },
    });
    expect(logs.some((line) => line.startsWith('warn: setup.action failed'))).toBe(true);
  });

  // Issue #86 (review C1/S1). Protects the `choosing` state of the guide: if a rejected dialog
  // were not answered, the button would stay disabled for good. Provenance: FABRICATED rejection.
  it('turns a rejected dialog into setup.binary failed plus a warning notice, writing nothing', async () => {
    const { controller, posted, setupCalls, binary, logs } = setup(fakeApi().api);
    binary.pickError = new Error('the dialog broke');
    await controller.handle({ type: 'setup.action', action: 'binary.choose' });
    expect(posted.filter((m) => m.type === 'setup.binary')).toEqual([
      { type: 'setup.binary', outcome: 'failed' },
    ]);
    expect(posted.at(-1)).toMatchObject({
      type: 'notice',
      level: 'warning',
      error: { message: 'the dialog broke' },
    });
    expect(setupCalls).toEqual(['binary.choose']);
    expect(logs.some((line) => line.startsWith('warn: setup.action failed'))).toBe(true);
  });

  it('shows reconnecting with the attempt while a restart is scheduled, and starting while restarting', () => {
    const { controller, posted } = setup(fakeApi().api);
    controller.onServerState({
      kind: 'unavailable',
      reason: 'exited',
      message: 'it died',
      retryInMs: 1000,
      attempt: 2,
    });
    expect(posted.at(-1)).toMatchObject({
      type: 'connection.state',
      connection: { state: 'reconnecting', attempt: 2 },
    });
    controller.onServerState({ kind: 'restarting', reason: 'command' });
    expect(posted.at(-1)).toEqual({ type: 'connection.state', connection: { state: 'starting' } });
    controller.onServerState({ kind: 'unavailable', reason: 'exited', message: 'gave up' });
    expect(posted.at(-1)).toMatchObject({ connection: { state: 'unavailable', reason: 'exited' } });
  });

  // Issue #11. Synthetic states: what the manager would publish for an external server.
  it('shows connecting as starting, and the external-server failures with their own reason', () => {
    const { controller, posted } = setup(fakeApi().api);
    controller.onServerState({
      kind: 'connecting',
      folder: 'C:\\work',
      url: 'http://127.0.0.1:4096',
    });
    expect(posted.at(-1)).toEqual({ type: 'connection.state', connection: { state: 'starting' } });
    for (const reason of ['unreachable', 'unauthorized', 'invalid-url'] as const) {
      controller.onServerState({ kind: 'unavailable', reason, message: `msg ${reason}` });
      expect(posted.at(-1)).toEqual({
        type: 'connection.state',
        connection: {
          state: 'unavailable',
          reason,
          error: { code: reason, message: `msg ${reason}` },
        },
      });
    }
  });

  it('a new password for the same external URL builds a new client and stream', () => {
    const { controller, streams } = setup(fakeApi().api);
    const external = (password: string): ServerState => ({
      kind: 'running',
      server: { ...SERVER, binaryPath: undefined, source: 'external', password },
    });
    controller.onServerState(external('one'));
    controller.onServerState(external('one'));
    expect(streams).toHaveLength(1);
    controller.onServerState(external('two'));
    expect(streams).toHaveLength(2);
    expect(streams[0]?.aborted()).toBe(true);
  });

  it("remembers the open session PER folder: switching folders reopens that folder's session", async () => {
    const { api } = fakeApi({ sessions: ['ses_a', 'ses_b'] });
    const { controller, snapshots, memoryWrites } = setup(api, 'ses_a');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_a');

    // Another folder has no remembered session: nothing is open there...
    controller.onServerState({
      kind: 'running',
      server: { ...SERVER, url: 'http://127.0.0.1:43999', folder: 'C:\\other' },
    });
    await controller.resync();
    expect(snapshots().at(-1)?.open).toBeUndefined();

    // ...and opening a session there stores it under THAT folder only.
    await controller.handle({ type: 'session.open', requestId: 'r1', sessionID: 'ses_b' });
    expect(memoryWrites.at(-1)).toEqual({ folder: 'C:\\other', id: 'ses_b' });

    // Back to the first folder: its own session comes back.
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_a');
  });
});

describe('focusRequest', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const target = { kind: 'permission', sessionID: 'ses_1', id: 'per_1' } as const;

  // Issue #35. Protects against a command running twice (the way `focusRequest` repeats itself would
  // re-run New Session or Stop on the next `ready`) and against one lost to a document still loading.
  // Fabricated view state (`view.ready`); a real hidden view is covered by `commands.test.ts`.
  describe('runUiCommand', () => {
    const uiCommands = (posted: HostToWebview[]) =>
      posted.flatMap((m) => (m.type === 'ui.command' ? [m.command] : []));

    it('posts now when the webview can take it and does not repeat it after the next ready', async () => {
      const { controller, posted, viewFocuses } = setup(fakeApi().api);
      controller.onServerState(RUNNING);
      controller.runUiCommand('session.stop');
      expect(uiCommands(posted)).toEqual(['session.stop']);
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual(['session.stop']);
      // The reveal of the command itself focused a document that existed: nothing to repeat.
      expect(viewFocuses.count).toBe(0);
    });

    it('keeps it for a hidden view and sends it once, after the snapshot and the ui.focus', async () => {
      const { controller, posted, view, viewFocuses } = setup(fakeApi().api);
      controller.onServerState(RUNNING);
      view.ready = false;
      controller.focusRequest(target);
      controller.runUiCommand('prompt.focus');
      controller.runUiCommand('session.new');
      controller.runUiCommand('session.new');
      expect(uiCommands(posted)).toEqual([]);
      view.ready = true;
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual(['prompt.focus', 'session.new']);
      const types = posted.map((m) => m.type);
      expect(types.indexOf('ui.command')).toBeGreaterThan(types.lastIndexOf('snapshot'));
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual(['prompt.focus', 'session.new']);
      // Once, for the flush that sent them; the second ready had nothing to send.
      expect(viewFocuses.count).toBe(1);
    });

    it('drops a kept command older than the focus TTL', async () => {
      const { controller, posted, view } = setup(fakeApi().api);
      controller.onServerState(RUNNING);
      const now = Date.now();
      const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
      view.ready = false;
      controller.runUiCommand('session.stop');
      spy.mockReturnValue(now + FOCUS_REQUEST_TTL_MS + 1);
      view.ready = true;
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual([]);
    });

    it('keeps it when the view hides again during the resync', async () => {
      const { controller, posted, view } = setup(fakeApi().api);
      controller.onServerState(RUNNING);
      view.ready = false;
      controller.runUiCommand('session.stop');
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual([]);
      view.ready = true;
      await controller.onWebviewReady();
      expect(uiCommands(posted)).toEqual(['session.stop']);
    });

    it('relays chat.focusChanged to the focus dependency', async () => {
      const { controller, focusCalls } = setup(fakeApi().api);
      await controller.handle({ type: 'chat.focusChanged', focused: true });
      await controller.handle({ type: 'chat.focusChanged', focused: false });
      expect(focusCalls).toEqual([true, false]);
    });
  });

  it('sends ui.focus now and again after the next snapshot of a webview that was loading', async () => {
    const { controller, posted } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    controller.focusRequest(target);
    expect(posted.at(-1)).toEqual({ type: 'ui.focus', target });
    await controller.onWebviewReady();
    const types = posted.map((m) => m.type);
    expect(types.lastIndexOf('ui.focus')).toBeGreaterThan(types.lastIndexOf('snapshot'));
    // Only once: a later ready does not steal the focus again.
    const focuses = posted.filter((m) => m.type === 'ui.focus').length;
    await controller.onWebviewReady();
    expect(posted.filter((m) => m.type === 'ui.focus').length).toBe(focuses);
  });

  it('does not repeat a focus request that is too old', async () => {
    const { controller, posted } = setup(fakeApi().api);
    controller.onServerState(RUNNING);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    controller.focusRequest(target);
    const sent = posted.filter((m) => m.type === 'ui.focus').length;
    vi.spyOn(Date, 'now').mockReturnValue(now + FOCUS_REQUEST_TTL_MS + 1);
    await controller.onWebviewReady();
    expect(posted.filter((m) => m.type === 'ui.focus').length).toBe(sent);
  });
});

// E3-resolved-history (issues #56/#18). ALL DATA FABRICATED (the event shapes follow the types and
// the stable log lines of the controller); the full path against the synthetic server is covered by
// `chatController.e2e.test.ts` and, in a real VS Code, by `test:visual`.
describe('answered requests (E3-resolved-history)', () => {
  const ask = (streams: Array<{ options: EventStreamOptions<V2Event> }>, sessionID = 'ses_old') => {
    emit(streams, 'permission.asked', {
      id: 'per_1',
      sessionID,
      action: 'read',
      resources: ['SECRET-RESOURCE-.env', 'other'],
      save: ['*'],
      source: { type: 'tool', messageID: 'msg_1', id: 'call_1' },
    });
  };
  const answer = (
    streams: Array<{ options: EventStreamOptions<V2Event> }>,
    sessionID = 'ses_old',
    reply = 'once',
  ) => {
    emit(streams, 'permission.replied', { sessionID, requestID: 'per_1', reply });
  };

  it('attaches the record to permission.resolved and form.resolved, and logs only ids and the decision', () => {
    const { api } = fakeApi();
    const { controller, streams, posted, logs } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    ask(streams);
    answer(streams);
    expect(posted.at(-1)).toMatchObject({
      type: 'permission.resolved',
      permissionID: 'per_1',
      resolution: {
        kind: 'permission',
        id: 'per_1',
        sessionID: 'ses_old',
        tool: { messageID: 'msg_1', partID: 'call_1' },
        decision: 'once',
        action: 'read',
        resource: 'SECRET-RESOURCE-.env',
        withFeedback: false,
      },
    });
    emit(streams, 'form.created', { form: questionForm('frm_1', 'ses_old') });
    emit(streams, 'form.replied', {
      id: 'frm_1',
      sessionID: 'ses_old',
      answer: { q0: 'SECRET-ANSWER' },
    });
    expect(posted.at(-1)).toMatchObject({
      type: 'form.resolved',
      formID: 'frm_1',
      resolution: { kind: 'form', id: 'frm_1', outcome: 'answered', formKind: 'question' },
    });
    expect(logs).toContain('info: resolution recorded per_1 (once)');
    expect(logs).toContain('info: resolution recorded frm_1 (answered)');
    // Neither the resource of the permission nor the text of an answer reaches the log.
    expect(logs.join(' | ')).not.toContain('SECRET-RESOURCE');
    expect(logs.join(' | ')).not.toContain('SECRET-ANSWER');
  });

  it('leaves a resolved message without record when the host never saw the request asked', () => {
    const { api } = fakeApi();
    const { controller, streams, posted } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    answer(streams);
    const resolved = posted.at(-1);
    expect(resolved).toMatchObject({ type: 'permission.resolved' });
    expect(resolved !== undefined && 'resolution' in resolved).toBe(false);
  });

  it('the snapshot carries the records of the OPEN session only', async () => {
    const { api } = fakeApi();
    const { controller, streams, snapshots } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    ask(streams, 'ses_child');
    answer(streams, 'ses_child');
    ask(streams, 'ses_old');
    answer(streams, 'ses_old', 'reject');
    await controller.resync();
    expect(snapshots().at(-1)?.resolutions).toMatchObject([
      { id: 'per_1', sessionID: 'ses_old', decision: 'reject' },
    ]);
  });

  it('with no open session the snapshot carries no records', async () => {
    const { api } = fakeApi();
    const { controller, streams, snapshots } = setup(api);
    controller.onServerState(RUNNING);
    ask(streams, 'ses_child');
    answer(streams, 'ses_child');
    await controller.resync();
    expect(snapshots().at(-1)?.resolutions).toEqual([]);
  });

  it('survives Restart Server and a stream stop: the records are history, not pending state', async () => {
    const { api } = fakeApi();
    const { controller, streams, snapshots } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    ask(streams);
    answer(streams);
    controller.onServerState({ kind: 'restarting', reason: 'command' });
    controller.onServerState({
      kind: 'running',
      server: { ...SERVER, url: 'http://127.0.0.1:43212' },
    });
    await controller.resync();
    expect(snapshots().at(-1)?.resolutions).toMatchObject([{ id: 'per_1', decision: 'once' }]);
    controller.onServerState({ kind: 'stopping' });
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.resolutions).toMatchObject([{ id: 'per_1' }]);
  });

  it('records a request that only came from the snapshot (asked before the host connected)', async () => {
    const { api } = fakeApi({ permissions: [permissionRequest('per_1', 'ses_old')] });
    const { controller, streams, posted } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    await controller.resync();
    answer(streams);
    expect(posted.at(-1)).toMatchObject({
      type: 'permission.resolved',
      resolution: { id: 'per_1', decision: 'once' },
    });
  });

  /**
   * Protects the ORDER inside `resync()`: `completeWithLive` must run BEFORE `rememberAsks`.
   * `rememberAsks` REPLACES the remembered asks, so if it received the raw REST list, an ask the
   * stream announced while the REST was being read (and REST did not list) would be forgotten,
   * and its later `*.resolved` would yield no record (nor would the next snapshot carry one).
   * Found by the second review of E3-resolved-history (SUGGESTION 1); mutation-checked: moving
   * `rememberAsks` before `completeWithLive` makes this test fail. ALL DATA FABRICATED: the race
   * is forced by emitting the stream event from inside the fake `message.list`; whether a real
   * server interleaves like this is UNVERIFIED (the order itself is deterministic in the host).
   */
  it('keeps the record of an ask that arrived by the stream while the resync was reading REST', async () => {
    let injected = false;
    let emitAsk: () => void = () => undefined;
    const { api } = fakeApi({
      messageListImpl: () => {
        if (!injected) {
          injected = true;
          emitAsk();
        }
        return Promise.resolve({ data: [], cursor: {} });
      },
    });
    const { controller, streams, posted, snapshots } = setup(api, 'ses_old');
    emitAsk = () => {
      ask(streams);
    };
    controller.onServerState(RUNNING);
    await controller.resync();
    // The first resync read REST (empty permission list) and the stream added `per_1` meanwhile.
    expect(snapshots().at(-1)?.requests.permissions).toMatchObject([{ id: 'per_1' }]);
    answer(streams);
    expect(posted.at(-1)).toMatchObject({
      type: 'permission.resolved',
      resolution: { id: 'per_1', decision: 'once' },
    });
    await controller.resync();
    expect(snapshots().at(-1)?.resolutions).toMatchObject([{ id: 'per_1', decision: 'once' }]);
  });

  it('flags withFeedback only for a reject sent with text, and not when the call failed', async () => {
    const { api } = fakeApi();
    const { controller, streams, posted, seedPermission } = setup(api);
    controller.onServerState(RUNNING);
    seedPermission('per_1', 'ses_1');
    await controller.handle({
      type: 'permission.reply',
      requestId: 'r1',
      sessionID: 'ses_1',
      permissionID: 'per_1',
      decision: 'reject',
      message: "don't read secrets",
    });
    emit(streams, 'permission.replied', {
      sessionID: 'ses_1',
      requestID: 'per_1',
      reply: 'reject',
    });
    expect(posted.at(-1)).toMatchObject({ resolution: { withFeedback: true } });

    // A reply the server refused must not leave the flag behind for a later cascade.
    const failing = fakeApi({ replyError: { _tag: 'SomethingElse', message: 'nope' } });
    const second = setup(failing.api);
    second.controller.onServerState(RUNNING);
    second.seedPermission('per_2', 'ses_1');
    await second.controller.handle({
      type: 'permission.reply',
      requestId: 'r2',
      sessionID: 'ses_1',
      permissionID: 'per_2',
      decision: 'reject',
      message: 'will fail',
    });
    emit(second.streams, 'permission.replied', {
      sessionID: 'ses_1',
      requestID: 'per_2',
      reply: 'reject',
    });
    expect(second.posted.at(-1)).toMatchObject({ resolution: { withFeedback: false } });
  });

  it('flags withMessage for a form cancelled with a note', async () => {
    const { api } = fakeApi();
    const { controller, streams, posted, seedForm } = setup(api);
    controller.onServerState(RUNNING);
    seedForm('frm_1', 'ses_1');
    await controller.handle({
      type: 'form.cancel',
      requestId: 'c1',
      sessionID: 'ses_1',
      formID: 'frm_1',
      message: 'in my own words',
    });
    emit(streams, 'form.cancelled', { id: 'frm_1', sessionID: 'ses_1' });
    expect(posted.at(-1)).toMatchObject({
      type: 'form.resolved',
      outcome: 'cancelled',
      resolution: { withMessage: true },
    });
  });
});

// ---------------------------------------------------------------------------------------------
// E4-session-management (issue #20). Fake client and hand-made events: they prove the controller's
// logic (what it asks `session.list`, what it forgets, who is asked before a delete), NOT the
// contract with the server; the HTTP wiring against a synthetic server is in
// `chatController.e2e.test.ts` and the real server's behaviour was only seen by the planner spike
// (opencode 2.0.32, Windows 11, 21/10/2026).
// ---------------------------------------------------------------------------------------------

/** The messages without the `connection.state` that `onServerState` posts first. */
const withoutConnection = (posted: HostToWebview[]): HostToWebview[] =>
  posted.filter((message) => message.type !== 'connection.state');

/** `count` rows ses_p0.. as a full page of the session list. */
const pageOf = (count: number, prefix = 'ses_p'): SessionInfo[] =>
  Array.from({ length: count }, (_, index) => sessionInfo(`${prefix}${String(index)}`));

describe('sessions.query (issue #20)', () => {
  it('asks for the first page of ROOT sessions of the folder and publishes it, mirrored', async () => {
    const { api, listInputs } = fakeApi({
      listImpl: () => Promise.resolve({ data: pageOf(2), cursor: { next: 'CUR1' } }),
    });
    const { controller, posted, streams, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'sessions.query',
      requestId: 'q1',
      search: '  beta  ',
      more: false,
    });
    expect(listInputs).toEqual([
      { directory: 'C:\\work', order: 'desc', limit: 50, parentID: null, search: 'beta' },
    ]);
    const page = posted.find((m) => m.type === 'sessions.page');
    expect(page).toMatchObject({
      type: 'sessions.page',
      requestId: 'q1',
      append: false,
      hasMore: false, // 2 rows < 50: the cursor the server returns anyway does not mean "more"
    });
    expect(page?.type === 'sessions.page' && page.sessions.map((s) => s.id)).toEqual([
      'ses_p0',
      'ses_p1',
    ]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'q1' });
    // Never the search text in the log.
    expect(logs).toContain('info: sessions page (2, more: false)');
    expect(logs.join('\n')).not.toContain('beta');

    // Mirrored: a rename of a row that only this page showed reaches the webview.
    emit(streams, 'session.renamed', { sessionID: 'ses_p1', title: 'Renamed elsewhere' });
    expect(posted.at(-1)).toMatchObject({
      type: 'session.upserted',
      session: { id: 'ses_p1', title: 'Renamed elsewhere' },
    });
  });

  it('continues with ONLY the stored cursor, and a full page says there may be more', async () => {
    const answers = [
      { data: pageOf(50), cursor: { next: 'CUR1' } },
      { data: pageOf(3, 'ses_q'), cursor: { next: 'CUR2' } },
    ];
    const { api, listInputs } = fakeApi({
      listImpl: () => Promise.resolve(answers.shift() ?? { data: [], cursor: {} }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'sessions.query', requestId: 'q1', search: '', more: false });
    await controller.handle({ type: 'sessions.query', requestId: 'q2', search: '', more: true });
    expect(listInputs[1]).toEqual({ cursor: 'CUR1' });
    const pages = posted.flatMap((m) => (m.type === 'sessions.page' ? [m] : []));
    expect(pages.map((p) => [p.requestId, p.append, p.hasMore])).toEqual([
      ['q1', false, true],
      ['q2', true, false], // CUR2 exists but 3 < 50: this was the last page
    ]);
    // The cursor itself never travels to the webview.
    expect(JSON.stringify(posted)).not.toContain('CUR1');
    expect(JSON.stringify(posted)).not.toContain('CUR2');
  });

  it('starts again when "more" arrives for another search, and after a refused cursor', async () => {
    let mode: 'ok' | 'bad' = 'ok';
    const { api, listInputs } = fakeApi({
      listImpl: () =>
        mode === 'ok'
          ? Promise.resolve({ data: pageOf(50), cursor: { next: 'CUR1' } })
          : // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            Promise.reject({ _tag: 'InvalidCursorError', message: 'bad cursor' }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'sessions.query', requestId: 'q1', search: 'a', more: false });
    await controller.handle({ type: 'sessions.query', requestId: 'q2', search: 'b', more: true });
    expect(listInputs[1]).toMatchObject({ search: 'b', limit: 50 }); // a new list, not the cursor
    mode = 'bad';
    await controller.handle({ type: 'sessions.query', requestId: 'q3', search: 'b', more: true });
    expect(posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'q3',
      error: { code: 'InvalidCursorError' },
    });
    mode = 'ok';
    await controller.handle({ type: 'sessions.query', requestId: 'q4', search: 'b', more: true });
    expect(listInputs[3]).toMatchObject({ search: 'b', limit: 50 }); // the cursor was dropped
  });

  /**
   * Protects against the webview staying in "loading" for ever: if the server goes away while a
   * page is in flight, the page is dropped but the request must still be answered (review S3 of
   * E4-session-management). ALL DATA FABRICATED: the server change is forced from inside the fake
   * `session.list`; no real server was stopped mid-query.
   */
  it('answers ServerUnavailable, and publishes no page, when the server goes away mid-query', async () => {
    let stop: () => void = () => undefined;
    const { api } = fakeApi({
      listImpl: () => {
        stop();
        return Promise.resolve({ data: pageOf(2), cursor: {} });
      },
    });
    const { controller, posted } = setup(api);
    stop = () => {
      controller.onServerState({ kind: 'stopped' });
    };
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'sessions.query', requestId: 'q1', search: '', more: false });
    expect(posted.some((m) => m.type === 'sessions.page')).toBe(false);
    expect(posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'q1',
      error: { code: 'ServerUnavailable' },
    });
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'sessions.query', requestId: 'q1', search: '', more: false });
    expect(posted).toMatchObject([
      { type: 'request.result', requestId: 'q1', error: { code: 'ServerUnavailable' } },
    ]);
  });
});

describe('session.rename (issue #20)', () => {
  it('sends the trimmed title and logs the id but not the title', async () => {
    const { api, updates } = fakeApi();
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'session.rename',
      requestId: 'r1',
      sessionID: 'ses_a',
      title: '  Secret plan  ',
    });
    expect(updates).toEqual([{ sessionID: 'ses_a', title: 'Secret plan' }]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: session renamed ses_a');
    expect(logs.join('\n')).not.toContain('Secret plan');
  });

  it('refuses a blank or overlong title WITHOUT calling the server (a blank one runs the LLM)', async () => {
    const { api, updates } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    for (const title of ['   ', 'x'.repeat(MAX_SESSION_TITLE_LENGTH + 1)]) {
      await controller.handle({
        type: 'session.rename',
        requestId: 'r1',
        sessionID: 'ses_a',
        title,
      });
      expect(posted.at(-1)).toMatchObject({
        type: 'request.result',
        error: { code: 'InvalidTitle' },
      });
    }
    expect(updates).toEqual([]);
  });

  it('reports a session that no longer exists as removed, besides the error', async () => {
    const { api } = fakeApi({
      updateError: { _tag: 'SessionNotFoundError', message: 'Session not found' },
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'session.rename',
      requestId: 'r1',
      sessionID: 'ses_gone',
      title: 'New',
    });
    expect(withoutConnection(posted)).toMatchObject([
      { type: 'session.removed', sessionID: 'ses_gone' },
      { type: 'request.result', requestId: 'r1', error: { code: 'SessionNotFoundError' } },
    ]);
  });
});

describe('session.delete (issue #20)', () => {
  it('asks the user first, with the title from the server and the running flag from active()', async () => {
    const { api, sessionRemoves, calls } = fakeApi({
      titles: { ses_a: 'Fix the build' },
      active: { ses_a: { type: 'running' } },
    });
    const { controller, confirmations, logs, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.delete', requestId: 'r1', sessionID: 'ses_a' });
    expect(confirmations).toEqual([{ title: 'Fix the build', running: true }]);
    expect(calls.indexOf('session.get')).toBeLessThan(calls.indexOf('session.remove'));
    expect(sessionRemoves).toEqual([{ sessionID: 'ses_a' }]);
    expect(logs).toContain('info: session deleted ses_a');
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
  });

  it('does NOT delete when the user declines, and answers success', async () => {
    const { api, sessionRemoves } = fakeApi();
    const { controller, posted, logs } = setup(api, undefined, undefined, undefined, () =>
      Promise.resolve(false),
    );
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.delete', requestId: 'r1', sessionID: 'ses_a' });
    expect(sessionRemoves).toEqual([]);
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: session delete cancelled ses_a');
  });

  it('reports a session that is already gone as removed, without asking anyone', async () => {
    const { api } = fakeApi({
      getError: { _tag: 'SessionNotFoundError', message: 'Session not found' },
    });
    const { controller, posted, confirmations } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.delete', requestId: 'r1', sessionID: 'ses_gone' });
    expect(confirmations).toEqual([]);
    expect(withoutConnection(posted)).toMatchObject([
      { type: 'session.removed', sessionID: 'ses_gone' },
      { type: 'request.result', requestId: 'r1', error: { code: 'SessionNotFoundError' } },
    ]);
  });

  it('a failed delete is an error result and leaves the open session alone', async () => {
    const { api } = fakeApi({
      sessionRemoveError: { _tag: 'UnexpectedStatus', message: 'boom' },
      sessions: ['ses_open'],
    });
    const { controller, posted, memoryWrites } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.delete', requestId: 'r1', sessionID: 'ses_open' });
    expect(posted.at(-1)).toMatchObject({
      type: 'request.result',
      error: { code: 'UnexpectedStatus' },
    });
    expect(memoryWrites).toEqual([]);
  });
});

describe('the open session being deleted (issue #20)', () => {
  const settle = async () => {
    await flush();
  };

  it('forgets it, memory included, and the next prompt creates a session instead of using the dead one', async () => {
    const { api, calls, prompts } = fakeApi({ sessions: ['ses_open'] });
    const { controller, posted, streams, memoryWrites, logs } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    emit(streams, 'session.deleted', { sessionID: 'ses_open' });
    await settle();
    expect(posted.at(-2)).toEqual({ type: 'session.removed', sessionID: 'ses_open' });
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: undefined }]);
    expect(logs).toContain('info: open session deleted ses_open');

    await controller.handle({
      type: 'prompt.send',
      requestId: 'p1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    expect(calls).toContain('session.create');
    expect(prompts.map((p) => p.sessionID)).toEqual(['ses_new']);
  });

  it('tells the user when ANOTHER client deleted it, and stays quiet about our own delete', async () => {
    // Elsewhere: only the event.
    const elsewhere = setup(fakeApi({ sessions: ['ses_open'] }).api, 'ses_open');
    elsewhere.controller.onServerState(RUNNING);
    await elsewhere.controller.resync();
    emit(elsewhere.streams, 'session.deleted', { sessionID: 'ses_open' });
    expect(elsewhere.posted).toContainEqual({
      type: 'notice',
      level: 'info',
      error: { code: 'SessionDeleted', message: 'The open session was deleted outside this view' },
    });

    // Ours: the server publishes the event BEFORE the HTTP answer (planner spike, same millisecond).
    const own = setup(
      fakeApi({
        sessions: ['ses_open'],
        removeImpl: ({ sessionID }) => {
          emit(own.streams, 'session.deleted', { sessionID });
          return Promise.resolve();
        },
      }).api,
      'ses_open',
    );
    own.controller.onServerState(RUNNING);
    await own.controller.resync();
    await own.controller.handle({ type: 'session.delete', requestId: 'r1', sessionID: 'ses_open' });
    expect(own.posted.some((m) => m.type === 'notice')).toBe(false);
    expect(own.posted.filter((m) => m.type === 'session.removed')).not.toHaveLength(0);
    expect(own.memoryWrites).toEqual([{ folder: SERVER.folder, id: undefined }]);
  });

  /**
   * Protects `resync` (review W1 of E4-session-management): the open session is deleted WHILE
   * `message.list` is in flight and the server answered before deleting. The snapshot must not
   * bring the dead session back: no `open`, no row for it, and the next prompt creates a session.
   * ALL DATA FABRICATED: the deletion is emitted from inside the fake `message.list`; whether a
   * real server interleaves like this is UNVERIFIED (the window is narrow and was not reproduced).
   */
  it('publishes no open session, nor its row, when it is deleted while its messages are being read', async () => {
    let remove: () => void = () => undefined;
    const { api, prompts } = fakeApi({
      sessions: ['ses_open', 'ses_other'],
      messageListImpl: () => {
        remove();
        return Promise.resolve({ data: [], cursor: {} });
      },
    });
    const { controller, streams, snapshots } = setup(api, 'ses_open');
    remove = () => {
      emit(streams, 'session.deleted', { sessionID: 'ses_open' });
    };
    controller.onServerState(RUNNING);
    await controller.resync();
    const snapshot = snapshots().at(-1);
    expect(snapshot?.open).toBeUndefined();
    expect(snapshot?.sessions.map((row) => row.id)).toEqual(['ses_other']);

    await controller.handle({
      type: 'prompt.send',
      requestId: 'p1',
      text: 'hi',
      delivery: 'queue',
      files: [],
    });
    expect(prompts.map((p) => p.sessionID)).toEqual(['ses_new']);
  });

  it('does not touch the open session when ANOTHER session is deleted', async () => {
    const { api } = fakeApi({ sessions: ['ses_open', 'ses_other'] });
    const { controller, posted, streams, memoryWrites } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    emit(streams, 'session.deleted', { sessionID: 'ses_other' });
    expect(memoryWrites).toEqual([]);
    expect(posted.some((m) => m.type === 'notice')).toBe(false);
  });

  it('drops the pending requests of the deleted session (nothing replies to them)', async () => {
    const { api } = fakeApi({ sessions: ['ses_open'] });
    const { controller, streams, attentionCalls, seedPermission, seedForm } = setup(
      api,
      'ses_open',
    );
    controller.onServerState(RUNNING);
    await controller.resync();
    seedPermission('per_1', 'ses_open');
    seedPermission('per_2', 'ses_other');
    seedForm('frm_1', 'ses_open');
    expect(lastAttention(attentionCalls)).toEqual(['per_1', 'per_2', 'frm_1']);
    emit(streams, 'session.deleted', { sessionID: 'ses_open' });
    expect(lastAttention(attentionCalls)).toEqual(['per_2']);
  });
});

describe('session.new is lazy (issue #20)', () => {
  it('creates nothing on the server: forgets the open session and publishes a snapshot without one', async () => {
    const { api, calls } = fakeApi({ sessions: ['ses_open'] });
    const { controller, snapshots, memoryWrites, posted } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_open');
    await controller.handle({ type: 'session.new', requestId: 'n1' });
    expect(calls).not.toContain('session.create');
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: undefined }]);
    expect(snapshots().at(-1)?.open).toBeUndefined();
    expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'n1' });
  });

  it('the first prompt then creates the session through the usual path', async () => {
    const { api, calls, prompts } = fakeApi({ sessions: ['ses_open'] });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.new', requestId: 'n1' });
    await controller.handle({
      type: 'prompt.send',
      requestId: 'p1',
      text: 'hello',
      delivery: 'queue',
      files: [],
    });
    expect(calls.filter((call) => call === 'session.create')).toHaveLength(1);
    expect(prompts).toEqual([{ sessionID: 'ses_new', text: 'hello', delivery: 'queue' }]);
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_new');
  });

  it('answers ServerUnavailable without a server', async () => {
    const { controller, posted } = setup(fakeApi().api);
    await controller.handle({ type: 'session.new', requestId: 'n1' });
    expect(posted).toMatchObject([
      { type: 'request.result', requestId: 'n1', error: { code: 'ServerUnavailable' } },
    ]);
  });
});

describe('the open session row (issue #20)', () => {
  it('adds the row of an open session older than the 50 newest, so the header can name it', async () => {
    const { api } = fakeApi({ sessions: ['ses_new1'], titles: { ses_ancient: 'Old but gold' } });
    const { controller, snapshots } = setup(api, 'ses_ancient');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(
      snapshots()
        .at(-1)
        ?.sessions.map((s) => [s.id, s.title]),
    ).toEqual([
      ['ses_new1', undefined],
      ['ses_ancient', 'Old but gold'],
    ]);
  });

  it('a session.open of a row that no longer exists is also reported as removed', async () => {
    const { api } = fakeApi({
      getError: { _tag: 'SessionNotFoundError', message: 'Session not found' },
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'session.open', requestId: 'o1', sessionID: 'ses_gone' });
    expect(withoutConnection(posted)).toMatchObject([
      { type: 'session.removed', sessionID: 'ses_gone' },
      { type: 'request.result', requestId: 'o1', error: { code: 'SessionNotFoundError' } },
    ]);
  });
});

// Issue #21 (E4-fork-subsessions). The fake client answers with hand-made rows shaped like the
// ones the planner spike saw in a real opencode 2.0.32 (Windows 11, 21/10/2026): a fork is a ROOT
// row with `fork.sessionID`, a subagent child has `parentID`. These tests pin the controller's
// coordination; the contract with the server is the spike's, and the HTTP wiring is covered by
// `chatController.e2e.test.ts` against the synthetic server.

/** A session row with extra wire fields (`parentID`, `fork`, `title`) merged into the default. */
const rowWith = (id: string, extra: object): SessionInfo =>
  wire<SessionInfo>(JSON.stringify({ ...sessionInfo(id), ...extra }));

/** Rejects like the real client does: with the server's error body, not an Error. */
const reject = (body: object): Promise<never> =>
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
  Promise.reject(body);

const forkBoundary = { type: 'before', messageID: 'msg_2' };

describe('session.fork (issue #21)', () => {
  it('forks before the message, publishes the row, then opens the new session', async () => {
    const { api, forks } = fakeApi({
      forkImpl: () =>
        Promise.resolve(
          rowWith('ses_fork', { fork: { sessionID: 'ses_1', boundary: forkBoundary } }),
        ),
    });
    const { controller, posted, memoryWrites, logs } = setup(api, 'ses_1');
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'session.fork',
      requestId: 'f1',
      sessionID: 'ses_1',
      messageID: 'msg_2',
    });
    expect(forks).toEqual([{ sessionID: 'ses_1', before: 'msg_2' }]);
    const sent = withoutConnection(posted);
    expect(sent.map((m) => m.type)).toEqual(['session.upserted', 'snapshot', 'request.result']);
    expect(sent[0]).toMatchObject({ session: { id: 'ses_fork', forkOf: 'ses_1' } });
    expect(sent[1]).toMatchObject({ snapshot: { open: { sessionID: 'ses_fork' } } });
    expect(sent[2]).toEqual({ type: 'request.result', requestId: 'f1' });
    expect(memoryWrites).toEqual([{ folder: SERVER.folder, id: 'ses_fork' }]);
    expect(logs).toContain('info: session forked ses_1 -> ses_fork');
  });

  it('keeps the open session, and answers the error, when the message does not exist', async () => {
    const { api } = fakeApi({
      forkImpl: () => reject({ _tag: 'MessageNotFoundError', message: 'Message not found' }),
    });
    const { controller, posted, memoryWrites } = setup(api, 'ses_1');
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'session.fork',
      requestId: 'f1',
      sessionID: 'ses_1',
      messageID: 'msg_gone',
    });
    expect(withoutConnection(posted)).toMatchObject([
      { type: 'request.result', requestId: 'f1', error: { code: 'MessageNotFoundError' } },
    ]);
    expect(memoryWrites).toEqual([]);
  });

  it('also reports the source session as removed when the server says it is gone', async () => {
    const { api } = fakeApi({
      forkImpl: () => reject({ _tag: 'SessionNotFoundError', message: 'Session not found' }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'session.fork',
      requestId: 'f1',
      sessionID: 'ses_gone',
      messageID: 'msg_1',
    });
    expect(withoutConnection(posted)).toMatchObject([
      { type: 'session.removed', sessionID: 'ses_gone' },
      { type: 'request.result', requestId: 'f1', error: { code: 'SessionNotFoundError' } },
    ]);
  });

  it('answers ServerUnavailable without a server, and when the server changed meanwhile', async () => {
    const idle = setup(fakeApi().api);
    await idle.controller.handle({
      type: 'session.fork',
      requestId: 'f1',
      sessionID: 'ses_1',
      messageID: 'msg_1',
    });
    expect(idle.posted).toMatchObject([
      { type: 'request.result', requestId: 'f1', error: { code: 'ServerUnavailable' } },
    ]);

    let release: (info: SessionInfo) => void = () => undefined;
    const slow = setup(
      fakeApi({
        forkImpl: () =>
          new Promise<SessionInfo>((resolve) => {
            release = resolve;
          }),
      }).api,
      'ses_1',
    );
    slow.controller.onServerState(RUNNING);
    const pending = slow.controller.handle({
      type: 'session.fork',
      requestId: 'f2',
      sessionID: 'ses_1',
      messageID: 'msg_1',
    });
    slow.controller.onServerState({ kind: 'stopped' });
    release(sessionInfo('ses_fork'));
    await pending;
    expect(slow.posted.some((m) => m.type === 'session.upserted')).toBe(false);
    expect(slow.posted.at(-1)).toMatchObject({
      type: 'request.result',
      requestId: 'f2',
      error: { code: 'ServerUnavailable' },
    });
  });

  it('reads and publishes the row of a fork made by another client (session.forked has no title)', async () => {
    const { api, calls } = fakeApi({
      getImpl: (id) =>
        Promise.resolve(
          rowWith(id, {
            title: 'Chat (fork #1)',
            fork: { sessionID: 'ses_1', boundary: forkBoundary },
          }),
        ),
    });
    const { controller, posted, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'session.forked', {
      sessionID: 'ses_fork',
      parentID: 'ses_1',
      boundary: forkBoundary,
    });
    await flush();
    expect(calls).toContain('session.get');
    expect(posted).toContainEqual({
      type: 'session.upserted',
      session: {
        id: 'ses_fork',
        title: 'Chat (fork #1)',
        forkOf: 'ses_1',
        createdAt: 1,
        updatedAt: 2,
        usage: {
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        },
      },
    });
  });

  /**
   * Protects review S2 of #21: a `session.deleted` that lands while the row of a bare
   * `session.forked` is being read must win over the late answer. SYNTHETIC: ordering forced
   * with a deferred `session.get`.
   */
  it('does not republish the row of a forked session deleted while it was being read', async () => {
    let answer: (row: SessionInfo) => void = () => undefined;
    const { api } = fakeApi({
      getImpl: (id) =>
        new Promise<SessionInfo>((resolve) => {
          answer = () => {
            resolve(rowWith(id, { title: 'Chat (fork #1)' }));
          };
        }),
    });
    const { controller, posted, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'session.forked', {
      sessionID: 'ses_fork',
      parentID: 'ses_1',
      boundary: forkBoundary,
    });
    await flush();
    emit(streams, 'session.deleted', { sessionID: 'ses_fork' });
    answer(sessionInfo('ses_fork'));
    await flush();
    expect(posted.some((m) => m.type === 'session.upserted')).toBe(false);
  });

  it('ignores a forked session that is already gone, and survives other read failures', async () => {
    const gone = setup(
      fakeApi({ getError: { _tag: 'SessionNotFoundError', message: 'nope' } }).api,
    );
    gone.controller.onServerState(RUNNING);
    emit(gone.streams, 'session.forked', {
      sessionID: 'ses_fork',
      parentID: 'ses_1',
      boundary: forkBoundary,
    });
    await flush();
    expect(gone.posted.some((m) => m.type === 'session.upserted' || m.type === 'notice')).toBe(
      false,
    );

    const broken = setup(fakeApi({ getError: { _tag: 'Transport', message: 'down' } }).api);
    broken.controller.onServerState(RUNNING);
    emit(broken.streams, 'session.forked', {
      sessionID: 'ses_fork',
      parentID: 'ses_1',
      boundary: forkBoundary,
    });
    await flush();
    expect(
      broken.logs.some((l) => l.startsWith('warn: could not read forked session ses_fork')),
    ).toBe(true);
  });
});

describe('the lineage of the open session (issue #21)', () => {
  it('adds the children, the parent and nothing twice', async () => {
    const { api, childListInputs } = fakeApi({
      sessions: ['ses_other'],
      children: [
        rowWith('ses_kid1', { parentID: 'ses_open' }),
        rowWith('ses_kid2', { parentID: 'ses_open' }),
      ],
      getImpl: (id) =>
        Promise.resolve(
          id === 'ses_open' ? rowWith(id, { parentID: 'ses_parent' }) : sessionInfo(id),
        ),
    });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(
      snapshots()
        .at(-1)
        ?.sessions.map((s) => s.id),
    ).toEqual(['ses_other', 'ses_open', 'ses_kid1', 'ses_kid2', 'ses_parent']);
    expect(childListInputs).toEqual([
      { directory: SERVER.folder, parentID: 'ses_open', order: 'desc', limit: 50 },
    ]);
  });

  it('adds the original of an open fork', async () => {
    const { api } = fakeApi({
      getImpl: (id) =>
        Promise.resolve(
          id === 'ses_fork'
            ? rowWith(id, { fork: { sessionID: 'ses_orig', boundary: forkBoundary } })
            : rowWith(id, { title: 'Original' }),
        ),
    });
    const { controller, snapshots } = setup(api, 'ses_fork');
    controller.onServerState(RUNNING);
    await controller.resync();
    const rows = snapshots().at(-1)?.sessions ?? [];
    expect(rows.map((s) => [s.id, s.forkOf, s.title])).toEqual([
      ['ses_fork', 'ses_orig', undefined],
      ['ses_orig', undefined, 'Original'],
    ]);
  });

  it('does not look the parent up again when it is already among the newest rows', async () => {
    const { api, calls } = fakeApi({
      listImpl: () =>
        Promise.resolve({
          data: [rowWith('ses_parent', {}), rowWith('ses_open', { parentID: 'ses_parent' })],
          cursor: {},
        }),
    });
    const { controller } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(calls).not.toContain('session.get');
  });

  it('still sends the snapshot when the parent read fails', async () => {
    const { api } = fakeApi({
      listImpl: () =>
        Promise.resolve({
          data: [rowWith('ses_open', { parentID: 'ses_parent' })],
          cursor: {},
        }),
      getImpl: () => reject({ _tag: 'SessionNotFoundError', message: 'gone' }),
    });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(
      snapshots()
        .at(-1)
        ?.sessions.map((s) => s.id),
    ).toEqual(['ses_open']);
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_open');
  });

  /**
   * Protects the plan's promise that a failing children list never costs the snapshot (review W3
   * of #21). SYNTHETIC: the failure is injected by the fake client, not seen on a real server.
   */
  it('still sends the snapshot when the children list fails', async () => {
    const { api, calls } = fakeApi({
      sessions: ['ses_open'],
      childrenError: { _tag: 'Transport', message: 'down' },
    });
    const { controller, snapshots, logs } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(calls).toContain('session.list.children');
    expect(snapshots().at(-1)?.open?.sessionID).toBe('ses_open');
    expect(
      snapshots()
        .at(-1)
        ?.sessions.map((s) => s.id),
    ).toEqual(['ses_open']);
    expect(logs.some((l) => l.startsWith('debug: could not read the children'))).toBe(true);
  });

  /**
   * Protects the fault tolerance of the parent/original reads (review S3): both rows arrive, and
   * one failing read does not lose the other. It does NOT prove the reads run in parallel (it
   * passes with sequential awaits too; review E4-fork-subsessions/review-2). SYNTHETIC fake client.
   */
  it('reads the parent and the original together and keeps the one that worked', async () => {
    const { api } = fakeApi({
      listImpl: () =>
        Promise.resolve({
          data: [
            rowWith('ses_open', {
              parentID: 'ses_parent',
              fork: { sessionID: 'ses_orig', boundary: forkBoundary },
            }),
          ],
          cursor: {},
        }),
      getImpl: (id) =>
        id === 'ses_parent'
          ? reject({ _tag: 'SessionNotFoundError', message: 'gone' })
          : Promise.resolve(rowWith(id, { title: 'Original' })),
    });
    const { controller, snapshots } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(
      snapshots()
        .at(-1)
        ?.sessions.map((s) => s.id),
    ).toEqual(['ses_open', 'ses_orig']);
  });

  it('asks for no children when no session is open', async () => {
    const { api, calls } = fakeApi({ sessions: ['ses_a'] });
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(calls).not.toContain('session.list.children');
  });
});

/**
 * Issues #23/#24 (E5-model-agent-selectors): the catalog and the choice of model and agent.
 *
 * Protects against: a snapshot that waits for a slow `model.list`; a burst of reload events that
 * costs a load each; a failed load that wipes the catalog the selectors hold; a model or agent that
 * the server never validated reaching `switchModel` / `switchAgent` (the server accepts anything
 * and fails the NEXT turn, VERIFIED in the planner spike, opencode 2.0.32, Windows 11,
 * 21/10/2026, so the HOST must check); `switchAgent` called when the agent did not change (it does
 * not deduplicate and `plan` injects a reminder); a prompt sent after a failed switch (it would be
 * redelivered with the next good run); the precedence setting > last used > server default; and
 * (issue #186) the `new chats propose <model>` log line, written once per change of the proposal.
 * SYNTHETIC: a fake client with hand-made `ModelInfo` / `AgentInfo` in the shapes the spike saw.
 */
describe('catalog and selection (issues #23/#24)', () => {
  const GLM = { providerID: 'opencode', id: 'glm-5.3-flash-free' };
  const PICKLE = { providerID: 'opencode', id: 'big-pickle' };
  type PromptSend = Extract<WebviewToHost, { type: 'prompt.send' }>;
  const send = (extra: Partial<PromptSend> = {}): PromptSend => ({
    type: 'prompt.send',
    requestId: 'r1',
    text: 'hi',
    delivery: 'queue',
    files: [],
    ...extra,
  });
  const catalogs = (posted: HostToWebview[]) =>
    posted.flatMap((m) => (m.type === 'catalog' ? [m.catalog] : []));
  /** The last `request.result`: a refused send also reloads the catalog, which posts after it. */
  const lastResult = (posted: HostToWebview[]) =>
    posted.filter((m) => m.type === 'request.result').at(-1);
  /** A client whose `model.list` stays pending until `release()` is called. */
  const slowModels = () => {
    const fake = fakeApi();
    let release: () => void = () => undefined;
    const api: ChatApi = {
      ...fake.api,
      model: {
        ...fake.api.model,
        list: () =>
          new Promise((resolve) => {
            release = () => {
              resolve({ location: LOCATION, data: DEFAULT_MODELS });
            };
          }),
      },
    };
    return { api, release: () => release() };
  };

  /**
   * Protects: since opencode 2.4 a server that just started answers lists that are empty and then
   * hold only some providers, until its plugins are loaded. Publishing one announced that the
   * configured model was not offered, refused a prompt that named it, and let a new session start
   * with another model. SYNTHETIC: `plugin.list` is empty for the first `empty` reads and, until it
   * is not, the models are only another provider's (what a real 2.6.7 did with a configured
   * provider); fake timers stand in for the wait.
   */
  describe('a catalog that is still loading', () => {
    const loadingApi = (empty: number) => {
      const fake = fakeApi();
      let reads = 0;
      const partial = DEFAULT_MODELS.slice(0, 1);
      const api: ChatApi = {
        ...fake.api,
        plugin: {
          list: () => {
            reads += 1;
            return Promise.resolve({
              location: LOCATION,
              data: reads <= empty ? [] : [LOADED_PLUGIN],
            });
          },
        },
        model: {
          ...fake.api.model,
          list: () =>
            reads <= empty
              ? Promise.resolve({ location: LOCATION, data: partial })
              : fake.api.model.list(),
        },
      };
      return { ...fake, api, reads: () => reads };
    };
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('publishes only the complete one, with no notice, and holds a prompt that names a model', async () => {
      const { api, calls, switches, reads } = loadingApi(3);
      const { controller, posted, prefs } = setup(api);
      prefs.setting = 'opencode/glm-5.3-flash-free';
      controller.onServerState(RUNNING);
      const sent = controller.handle(send({ sessionID: 'ses_old', model: GLM }));
      await vi.advanceTimersByTimeAsync(500);
      expect(catalogs(posted)).toEqual([]);
      expect(calls).not.toContain('session.prompt');
      await vi.advanceTimersByTimeAsync(250);
      await sent;
      // Twice: the load, and the same catalog again once the model used is remembered.
      expect(catalogs(posted).map((c) => c.models.length)).toEqual([2, 2]);
      expect(reads()).toBe(4);
      expect(posted.filter((m) => m.type === 'notice')).toEqual([]);
      expect(switches).toEqual(['model:opencode/glm-5.3-flash-free']);
      expect(lastResult(posted)).not.toHaveProperty('error');
    });

    // The webview has no catalog yet, so its prompt carries neither model nor agent.
    it('starts a new session with the preferred model, though the prompt names none', async () => {
      const { api, creates } = loadingApi(3);
      const { controller, posted, prefs } = setup(api);
      prefs.setting = 'opencode/glm-5.3-flash-free';
      controller.onServerState(RUNNING);
      const sent = controller.handle(send());
      await vi.advanceTimersByTimeAsync(500);
      expect(creates).toEqual([]);
      await vi.advanceTimersByTimeAsync(250);
      await sent;
      expect(creates).toEqual([{ model: GLM }]);
      expect(lastResult(posted)).not.toHaveProperty('error');
    });

    it('answers ServerUnavailable and creates nothing if the server stops while it holds the prompt', async () => {
      const { api, creates, calls } = loadingApi(Infinity);
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      const sent = controller.handle(send());
      await vi.advanceTimersByTimeAsync(300);
      controller.onServerState({ kind: 'stopped' });
      await vi.advanceTimersByTimeAsync(250);
      await sent;
      expect(lastResult(posted)).toMatchObject({ error: { code: 'ServerUnavailable' } });
      expect(creates).toEqual([]);
      expect(calls).not.toContain('session.prompt');
    });

    it('still starts a new session when the catalog cannot be read', async () => {
      const { api, creates } = fakeApi({ catalogError: { _tag: 'ServerError', message: 'boom' } });
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send());
      expect(creates).toEqual([{}]);
      expect(lastResult(posted)).not.toHaveProperty('error');
    });

    it('goes on after 15 s, and does not wait again for that server', async () => {
      const { api, reads } = loadingApi(Infinity);
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      const load = controller.loadCatalog();
      await vi.advanceTimersByTimeAsync(14_900);
      expect(catalogs(posted)).toEqual([]);
      await vi.advanceTimersByTimeAsync(100);
      await load;
      expect(catalogs(posted)).toHaveLength(1);
      const after = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(after);
      await controller.loadCatalog(); // resolves with no timer advanced
      expect(catalogs(posted)).toHaveLength(2);
      controller.onServerState({ kind: 'stopped' });
      controller.onServerState(RUNNING);
      const restarted = controller.loadCatalog();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(catalogs(posted)).toHaveLength(2); // a new server gets its own wait
      await vi.advanceTimersByTimeAsync(15_000);
      await restarted;
      expect(catalogs(posted)).toHaveLength(3);
    });

    it('reads the catalog at once when the plugin list fails', async () => {
      const fake = fakeApi();
      const api: ChatApi = {
        ...fake.api,
        plugin: { list: () => Promise.reject(new Error('no such route')) },
      };
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      await controller.loadCatalog();
      expect(catalogs(posted).map((c) => c.models.length)).toEqual([2]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      {
        how: 'a stop',
        end: (c: ReturnType<typeof setup>['controller']) => {
          c.onServerState({ kind: 'stopped' });
        },
      },
      {
        how: 'a dispose',
        end: (c: ReturnType<typeof setup>['controller']) => {
          c.dispose();
        },
      },
    ])('$how meanwhile ends the wait with nothing published', async ({ end }) => {
      const { api, reads } = loadingApi(Infinity);
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      const load = controller.loadCatalog();
      await vi.advanceTimersByTimeAsync(300);
      const before = reads();
      end(controller);
      await vi.advanceTimersByTimeAsync(60_000);
      await load;
      expect(reads()).toBe(before);
      expect(catalogs(posted)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('publishes the catalog on server.connected', async () => {
    const { api, calls } = fakeApi();
    const { controller, posted, streams, logs } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'server.connected', {});
    await flush();
    await flush();
    expect(calls).toEqual(
      expect.arrayContaining(['model.list', 'provider.list', 'agent.list', 'model.default']),
    );
    const [catalog] = catalogs(posted);
    expect(catalog?.models.map((m) => m.id)).toEqual(['big-pickle', 'glm-5.3-flash-free']);
    expect(catalog?.models[0]).toMatchObject({
      free: true,
      status: 'active',
      contextLimit: 200000,
    });
    expect(catalog?.providers).toEqual([{ id: 'opencode', name: 'OpenCode' }]);
    expect(catalog?.agents.map((a) => a.id)).toEqual(['build', 'plan']);
    expect(catalog?.defaultAgent).toBe('build');
    expect(catalog?.serverDefault).toEqual(PICKLE);
    expect(catalog?.preferredModel).toBeUndefined();
    expect(logs).toContain('info: catalog loaded (2 models, 2 agents, 3 commands)');
  });

  it('does not make the snapshot wait for a slow model.list', async () => {
    const { api, release } = slowModels();
    const { controller, snapshots, streams, posted } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'server.connected', {});
    await flush();
    await flush();
    expect(snapshots()).toHaveLength(1);
    expect(catalogs(posted)).toHaveLength(0);
    release();
    await flush();
    await flush();
    expect(catalogs(posted)).toHaveLength(1);
  });

  it('coalesces a burst of reload events into at most two loads', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams, posted } = setup(api);
    controller.onServerState(RUNNING);
    for (const type of [
      'model.updated',
      'provider.updated',
      'agent.updated',
      'integration.updated',
      'credential.updated',
      'config.updated',
    ]) {
      emit(streams, type, {});
    }
    await flush();
    await flush();
    await flush();
    const loads = calls.filter((c) => c === 'model.list').length;
    expect(loads).toBeGreaterThanOrEqual(1);
    expect(loads).toBeLessThanOrEqual(2);
    expect(catalogs(posted).length).toBe(loads);
  });

  /**
   * Protects against the lost reload of issue #139: a request that lands after the load loop has
   * decided not to repeat, but before the run is cleared, must still get a read that starts after
   * it. SYNTHETIC: the fake answers at once, and the second request is made `offset` microtasks
   * after the first one for every offset that spans a whole load, so one of them falls in that gap
   * if it exists. A request counts as served when `model.list` was called again before its promise
   * resolved.
   */
  it('serves a load requested at any microtask of the previous one, the end included (#139)', async () => {
    const lost: number[] = [];
    for (let offset = 0; offset < 60; offset++) {
      const { api, calls } = fakeApi();
      const { controller } = setup(api);
      controller.onServerState(RUNNING);
      const reads = () => calls.filter((c) => c === 'model.list').length;
      const first = controller.loadCatalog();
      for (let tick = 0; tick < offset; tick++) await Promise.resolve();
      const before = reads();
      await controller.loadCatalog();
      if (reads() <= before) lost.push(offset);
      await first;
    }
    expect(lost).toEqual([]);
  });

  /**
   * Protects the epoch check of `repeatCatalogLoads` (issue #139): the loop of a load that started
   * for the server that left must not clear the load in flight for the new one when it ends, or
   * the next request would start a second load in parallel instead of joining it. SYNTHETIC: each
   * `model.list` waits until the test releases it, oldest first.
   */
  it('a load of the server that left does not clear the load of the new one (#139)', async () => {
    const fake = fakeApi();
    const pending: (() => void)[] = [];
    const api: ChatApi = {
      ...fake.api,
      model: {
        ...fake.api.model,
        list: () =>
          new Promise((resolve) => {
            pending.push(() => resolve({ location: LOCATION, data: DEFAULT_MODELS }));
          }),
      },
    };
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    const old = controller.loadCatalog();
    await flush();
    controller.onServerState({ kind: 'stopped' });
    controller.onServerState(RUNNING);
    const current = controller.loadCatalog();
    await flush();
    expect(pending).toHaveLength(2);
    pending.shift()?.(); // the read of the server that left ends
    await old;
    expect(controller.loadCatalog()).toBe(current);
    while (pending.length > 0) {
      pending.shift()?.();
      await flush();
    }
    await current;
  });

  it('keeps the previous catalog, warns and shows no notice when a reload fails', async () => {
    const good = fakeApi();
    let failNext = false;
    const flaky: ChatApi = {
      ...good.api,
      model: {
        ...good.api.model,
        list: (input) =>
          failNext
            ? // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
              Promise.reject({ _tag: 'ServerError', message: 'boom' })
            : good.api.model.list(input),
      },
    };
    const { controller, posted, logs, streams } = setup(flaky);
    controller.onServerState(RUNNING);
    emit(streams, 'model.updated', {});
    await flush();
    await flush();
    expect(catalogs(posted)).toHaveLength(1);
    failNext = true;
    emit(streams, 'model.updated', {});
    await flush();
    await flush();
    expect(catalogs(posted)).toHaveLength(1);
    expect(logs.some((l) => l.startsWith('warn: catalog load failed: ServerError'))).toBe(true);
    expect(posted.some((m) => m.type === 'notice')).toBe(false);
    // The held catalog still serves a send that carries a model.
    failNext = false;
    await controller.handle(send({ model: GLM }));
    expect(good.calls).toContain('session.prompt');
  });

  it('republishes the catalog AFTER the snapshot on ready', async () => {
    const { api } = fakeApi();
    const { controller, posted, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'model.updated', {});
    await flush();
    await flush();
    posted.length = 0;
    await controller.onWebviewReady();
    const types = posted.map((m) => m.type);
    expect(types.indexOf('catalog')).toBeGreaterThan(types.indexOf('snapshot'));
  });

  it('drops a load that finishes after the server went away', async () => {
    const { api, release } = slowModels();
    const { controller, posted, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'model.updated', {});
    await flush();
    controller.onServerState({ kind: 'stopped' });
    release();
    await flush();
    await flush();
    expect(catalogs(posted)).toHaveLength(0);
  });

  describe('which model a new session proposes', () => {
    const loaded = async (configure: (p: ReturnType<typeof setup>['prefs']) => void) => {
      const fake = fakeApi();
      const harness = setup(fake.api);
      configure(harness.prefs);
      harness.controller.onServerState(RUNNING);
      emit(harness.streams, 'model.updated', {});
      await flush();
      await flush();
      return { ...harness, ...fake };
    };

    it('the setting wins over the last used model', async () => {
      const { posted } = await loaded((p) => {
        p.setting = 'opencode/big-pickle';
        p.last = GLM;
      });
      expect(catalogs(posted).at(-1)?.preferredModel).toEqual(PICKLE);
    });

    it('without a setting the last used model applies', async () => {
      const { posted } = await loaded((p) => {
        p.last = GLM;
      });
      expect(catalogs(posted).at(-1)?.preferredModel).toEqual(GLM);
    });

    it('a setting the server does not offer is ignored: one warn line and one notice per value', async () => {
      const { controller, posted, logs, prefs } = await loaded((p) => {
        p.setting = 'opencode/nope';
        p.last = GLM;
      });
      expect(catalogs(posted).at(-1)?.preferredModel).toEqual(GLM);
      expect(logs).toContain('warn: default model setting ignored: unavailable');
      expect(posted.filter((m) => m.type === 'notice')).toHaveLength(1);
      controller.onPreferencesChanged();
      expect(posted.filter((m) => m.type === 'notice')).toHaveLength(1);
      prefs.setting = 'opencode/other';
      controller.onPreferencesChanged();
      expect(posted.filter((m) => m.type === 'notice')).toHaveLength(2);
      expect(logs.join('\n')).not.toContain('opencode/nope');
    });

    it('a change of the setting republishes the catalog with no REST call', async () => {
      const { controller, posted, prefs, calls } = await loaded(() => undefined);
      const before = calls.length;
      prefs.setting = 'opencode/glm-5.3-flash-free';
      controller.onPreferencesChanged();
      expect(calls.length).toBe(before);
      expect(catalogs(posted).at(-1)?.preferredModel).toEqual(GLM);
    });

    // Protects the `fake-server` case "sets the default model from the Settings tab and the chat
    // proposes it", which waits on this line (nothing else shows the catalog the chat holds).
    // Provenance: fabricated catalog and preferences (`fakeApi`, `prefs`).
    it('logs "new chats propose X" once per change of the proposal, not on a repeat', async () => {
      const { controller, logs, prefs } = await loaded(() => undefined);
      const lines = () => logs.filter((line) => line.includes('new chats propose'));
      expect(lines()).toEqual(['info: new chats propose opencode/big-pickle']);
      controller.onPreferencesChanged();
      expect(lines()).toHaveLength(1);
      prefs.setting = 'opencode/glm-5.3-flash-free';
      controller.onPreferencesChanged();
      controller.onPreferencesChanged();
      expect(lines()).toEqual([
        'info: new chats propose opencode/big-pickle',
        'info: new chats propose opencode/glm-5.3-flash-free',
      ]);
    });

    it('does nothing without a catalog', () => {
      const { api } = fakeApi();
      const { controller, posted } = setup(api);
      controller.onPreferencesChanged();
      expect(posted).toEqual([]);
    });
  });

  describe('prompt.send with a model and an agent', () => {
    it('creates a NEW session with both and calls no switch', async () => {
      const { api, creates, switches, calls } = fakeApi();
      const { controller, logs } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: GLM, agent: 'plan' }));
      expect(creates).toEqual([{ agent: 'plan', model: GLM }]);
      expect(switches).toEqual([]);
      expect(calls).toContain('session.prompt');
      expect(logs).toContain('info: agent selected plan for ses_new');
      expect(logs).toContain('info: model selected opencode/glm-5.3-flash-free for ses_new');
    });

    it('creates a new session with no fields when the webview sends neither', async () => {
      const { api, creates } = fakeApi();
      const { controller } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send());
      expect(creates).toEqual([{}]);
    });

    it('an existing session on the same agent and model: get, no switch, then the prompt', async () => {
      const { api, calls, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { agent: 'plan', model: { ...GLM, variant: 'default' } },
      });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      calls.length = 0;
      await controller.handle(send({ sessionID: 'ses_old', model: GLM, agent: 'plan' }));
      expect(switches).toEqual([]);
      expect(calls).toContain('session.get');
      expect(calls).toContain('session.prompt');
    });

    // Decision of Sergio (21/10/2026, review #1015 W1): a choice is PINNED. The server default here
    // (PICKLE / build) equals the choice, and the session still stores nothing, so both switches go.
    // Reverts the first design, which compared with the catalog default and skipped them.
    it('a session with nothing stored is PINNED even when the choice equals the server default', async () => {
      const { api, switches, calls } = fakeApi({ sessions: ['ses_old'] });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      calls.length = 0;
      await controller.handle(send({ sessionID: 'ses_old', model: PICKLE, agent: 'build' }));
      expect(switches).toEqual(['agent:build', 'model:opencode/big-pickle']);
      expect(calls.filter((c) => c === 'session.prompt' || c.startsWith('session.switch'))).toEqual(
        ['session.switchAgent', 'session.switchModel', 'session.prompt'],
      );
    });

    it('a session that stores only the model still gets the agent switch', async () => {
      const { api, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { model: PICKLE },
      });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle(send({ sessionID: 'ses_old', model: PICKLE, agent: 'build' }));
      expect(switches).toEqual(['agent:build']);
    });

    it('a different agent switches the agent BEFORE the model, both BEFORE the prompt', async () => {
      const { api, calls, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { agent: 'build', model: PICKLE },
      });
      const { controller, logs } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      calls.length = 0;
      await controller.handle(send({ sessionID: 'ses_old', model: GLM, agent: 'plan' }));
      expect(switches).toEqual(['agent:plan', 'model:opencode/glm-5.3-flash-free']);
      expect(calls.filter((c) => c === 'session.prompt' || c.startsWith('session.switch'))).toEqual(
        ['session.switchAgent', 'session.switchModel', 'session.prompt'],
      );
      expect(logs).toContain('info: agent selected plan for ses_old');
      expect(logs).toContain('info: model selected opencode/glm-5.3-flash-free for ses_old');
    });

    it('a different variant counts as a different model', async () => {
      const { api, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { model: GLM },
      });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle(send({ sessionID: 'ses_old', model: { ...GLM, variant: 'high' } }));
      expect(switches).toEqual(['model:opencode/glm-5.3-flash-free@high']);
    });

    it('refuses a model the catalog does not list: ModelUnavailable, no server call, catalog reloaded', async () => {
      const { api, calls, switches, creates } = fakeApi();
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: { providerID: 'opencode', id: 'nope' } }));
      expect(lastResult(posted)).toMatchObject({
        type: 'request.result',
        requestId: 'r1',
        error: { code: 'ModelUnavailable' },
      });
      expect(creates).toEqual([]);
      expect(switches).toEqual([]);
      expect(calls).not.toContain('session.prompt');
      await flush();
      await flush();
      expect(calls.filter((c) => c === 'model.list')).toHaveLength(2);
    });

    // Issue #61. FABRICATED catalog (variants low/high as the spike saw for glm-5.3-flash-free).
    it('refuses a variant the model does not list: VariantUnavailable, no server call, catalog reloaded', async () => {
      const { api, calls, creates, switches } = fakeApi();
      const { controller, posted, prefs } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: { ...GLM, variant: 'ultra' } }));
      expect(lastResult(posted)).toMatchObject({
        requestId: 'r1',
        error: { code: 'VariantUnavailable' },
      });
      expect(creates).toEqual([]);
      expect(switches).toEqual([]);
      expect(calls).not.toContain('session.prompt');
      expect(prefs.writes).toEqual([]);
      await flush();
      await flush();
      expect(calls.filter((c) => c === 'model.list')).toHaveLength(2);
    });

    it('a variant "default" from the webview counts as no variant (new session)', async () => {
      const { api, creates } = fakeApi();
      const { controller, posted, logs, prefs } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: { ...GLM, variant: 'default' } }));
      expect(lastResult(posted)).toEqual({ type: 'request.result', requestId: 'r1' });
      expect(creates).toEqual([{ model: GLM }]);
      expect(logs).toContain('info: model selected opencode/glm-5.3-flash-free for ses_new');
      expect(prefs.writes).toEqual([GLM]);
    });

    it('a variant "default" on a session stored on high switches back to no variant', async () => {
      const { api, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { model: { ...GLM, variant: 'high' } },
      });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle(
        send({ sessionID: 'ses_old', model: { ...GLM, variant: 'default' } }),
      );
      expect(switches).toEqual(['model:opencode/glm-5.3-flash-free']);
    });

    // Protects against `isModelRef` accepting extra keys: a foreign key from the webview must not
    // reach `session.create` nor the persisted last model. Synthetic message, no real webview.
    it('does not pass keys other than providerID, id and variant on to the server or the memory', async () => {
      const { api, creates } = fakeApi();
      const { controller, prefs } = setup(api);
      controller.onServerState(RUNNING);
      const withExtra = { ...GLM, variant: 'high', extra: 'x' };
      await controller.handle(send({ model: withExtra }));
      expect(creates).toEqual([{ model: { ...GLM, variant: 'high' } }]);
      expect(prefs.writes).toEqual([{ ...GLM, variant: 'high' }]);
      expect(Object.keys(prefs.writes[0] ?? {})).toEqual(['providerID', 'id', 'variant']);
    });

    it('creates a new session with the variant, logs it at the end of the line and remembers it', async () => {
      const { api, creates } = fakeApi();
      const { controller, logs, prefs } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: { ...GLM, variant: 'high' } }));
      expect(creates).toEqual([{ model: { ...GLM, variant: 'high' } }]);
      expect(logs).toContain(
        'info: model selected opencode/glm-5.3-flash-free for ses_new (variant high)',
      );
      expect(prefs.writes).toEqual([{ ...GLM, variant: 'high' }]);
    });

    it('switching an existing session to a variant logs it at the end of the line', async () => {
      const { api, switches } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { model: GLM },
      });
      const { controller, logs } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle(send({ sessionID: 'ses_old', model: { ...GLM, variant: 'low' } }));
      expect(switches).toEqual(['model:opencode/glm-5.3-flash-free@low']);
      expect(logs).toContain(
        'info: model selected opencode/glm-5.3-flash-free for ses_old (variant low)',
      );
    });

    it('refuses a hidden or subagent agent: AgentUnavailable', async () => {
      const { api, calls } = fakeApi();
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      for (const agent of ['title', 'general', 'nope']) {
        await controller.handle(send({ agent }));
        expect(lastResult(posted)).toMatchObject({ error: { code: 'AgentUnavailable' } });
      }
      expect(calls).not.toContain('session.prompt');
      expect(calls).not.toContain('session.create');
    });

    it('answers CatalogUnavailable when there is no catalog and loading it fails', async () => {
      const { api, calls } = fakeApi({ catalogError: { _tag: 'ServerError', message: 'down' } });
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: GLM }));
      expect(posted.at(-1)).toMatchObject({ error: { code: 'CatalogUnavailable' } });
      expect(calls).not.toContain('session.prompt');
    });

    it('loads the catalog first when there is none', async () => {
      const { api, calls } = fakeApi();
      const { controller } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: GLM }));
      expect(calls.indexOf('model.list')).toBeLessThan(calls.indexOf('session.prompt'));
    });

    it('a failing switch answers the error and sends NO prompt', async () => {
      const { api, calls } = fakeApi({
        sessions: ['ses_old'],
        sessionSelection: { agent: 'build' },
        switchError: { _tag: 'SessionNotFoundError', message: 'gone' },
      });
      const { controller, posted } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      await controller.handle(send({ sessionID: 'ses_old', agent: 'plan' }));
      expect(posted.at(-1)).toMatchObject({ error: { code: 'SessionNotFoundError' } });
      expect(calls).not.toContain('session.prompt');
    });

    it('without model or agent an existing session is left alone (no switch, no catalog)', async () => {
      const { api, calls } = fakeApi({ sessions: ['ses_old'] });
      const { controller } = setup(api, 'ses_old');
      controller.onServerState(RUNNING);
      calls.length = 0;
      await controller.handle(send({ sessionID: 'ses_old' }));
      expect(calls).not.toContain('session.switchModel');
      expect(calls).not.toContain('session.switchAgent');
      expect(calls).not.toContain('model.list');
    });

    it('remembers the model only after the prompt is accepted, and republishes the catalog', async () => {
      const failingApi = fakeApi({ promptImpl: () => Promise.reject(new Error('refused')) });
      const failing = setup(failingApi.api);
      failing.controller.onServerState(RUNNING);
      await failing.controller.handle(send({ model: GLM }));
      expect(failing.prefs.writes).toEqual([]);

      const ok = fakeApi();
      const good = setup(ok.api);
      good.controller.onServerState(RUNNING);
      await good.controller.handle(send({ model: GLM }));
      expect(good.prefs.writes).toEqual([GLM]);
      expect(catalogs(good.posted).at(-1)?.preferredModel).toEqual(GLM);
    });

    it('a failing write of the last model does not break the send', async () => {
      const { api, calls } = fakeApi();
      const { controller, posted, logs, prefs } = setup(api);
      prefs.writeError = new Error('disk full');
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: GLM }));
      expect(calls).toContain('session.prompt');
      expect(posted.filter((m) => m.type === 'request.result')).toEqual([
        { type: 'request.result', requestId: 'r1' },
      ]);
      expect(logs.some((l) => l.startsWith('warn: remembering the last model failed'))).toBe(true);
    });

    it('the log lines carry ids, never the text of the prompt', async () => {
      const { api } = fakeApi();
      const { controller, logs } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ model: GLM, agent: 'plan', text: 'SECRET-PROMPT-TEXT' }));
      expect(logs.join('\n')).not.toContain('SECRET-PROMPT-TEXT');
    });
  });
});

// ---------------------------------------------------------------------------------------------
// E7-session-diff (issue #31): the "Changed files" list and the native diff.
//
// Protects: the list reloaded on the events that can change it and on nothing else (a step of
// another session, a step that touched no file), a burst costing at most one more load, the list
// sent again after a snapshot, and above all the whitelist: the host opens a diff only for a path
// IT listed for the open session, so a webview (untrusted input) cannot make it open another file.
// Provenance: a FAKE client with hand-made `FileDiffInfo` rows and user messages; the module's
// own logic is in `sessionDiff.test.ts`, the real client over HTTP in `chatController.e2e.test.ts`.
// ---------------------------------------------------------------------------------------------
describe('changed files (issue #31)', () => {
  const STEP_TOKENS = { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } };
  const userMessage = (id: string): SessionMessageInfo =>
    wire<SessionMessageInfo>(
      JSON.stringify({ id, type: 'user', text: 'hi', time: { created: 1 } }),
    );
  const rowFor = (file: string, status: FileDiffInfo['status'] = 'modified'): FileDiffInfo => ({
    file,
    status,
    additions: 1,
    deletions: 1,
    patch: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n',
  });
  const stepEnded = (sessionID: string, files?: string[]) => ({
    sessionID,
    assistantMessageID: 'msg_a',
    finish: 'stop',
    cost: 0,
    tokens: STEP_TOKENS,
    ...(files === undefined ? {} : { files }),
  });
  /** A running controller with `ses_1` open and the fake serving `rows` as the diff. */
  function withOpenSession(rows: FileDiffInfo[] = [rowFor('src/a.ts')], editor?: EditorActions) {
    const api = fakeApi({
      sessions: ['ses_1'],
      userMessages: [userMessage('msg_1'), userMessage('msg_2')],
      diffImpl: () => Promise.resolve(rows),
    });
    const ctl = setup(api.api, 'ses_1', editor);
    ctl.controller.onServerState(RUNNING);
    return { ...api, ...ctl };
  }
  const diffLists = (posted: HostToWebview[]) =>
    posted.flatMap((m) => (m.type === 'session.diff' ? [m] : []));
  const absolute = (file: string): string => path.resolve(SERVER.folder, file);

  it('lists the files when a step of the open session ends with changed files', async () => {
    const { posted, streams, logs, diffInputs } = withOpenSession();
    emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    await flush();
    await flush();
    expect(diffLists(posted)).toEqual([
      {
        type: 'session.diff',
        sessionID: 'ses_1',
        files: [
          {
            path: 'src/a.ts',
            status: 'modified',
            additions: 1,
            deletions: 1,
            binary: false,
            tooLarge: false,
          },
        ],
      },
    ]);
    expect(diffInputs).toEqual([{ sessionID: 'ses_1', from: 'msg_1', to: 'msg_2', context: 0 }]);
    expect(logs).toContain('info: session diff: 1 files for ses_1');
  });

  /**
   * Protects P4=1 of E9-sidebar-home: the Sessions tree must repaint when the count of changed
   * files it shows (`changedFilesOf`) changes. FABRICATED rows on a fake client: it proves the
   * wiring of `onChangedFilesCount`, not what a real server returns.
   */
  it('announces a changed files list to the Sessions tree listener', async () => {
    const { streams, controller } = withOpenSession();
    const heard: string[] = [];
    const stop = controller.onChangedFilesCount((sessionID) => heard.push(sessionID));
    expect(controller.changedFilesOf('ses_1')).toBeUndefined();
    emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    await flush();
    await flush();
    expect(heard).toEqual(['ses_1']);
    expect(controller.changedFilesOf('ses_1')).toBe(1);
    stop();
  });

  it('also reloads when a step FAILS with changed files', async () => {
    const { streams, diffInputs } = withOpenSession();
    emit(streams, 'session.step.failed', {
      ...stepEnded('ses_1', ['src/a.ts']),
      error: { type: 'aborted', message: 'Step interrupted' },
    });
    await flush();
    await flush();
    expect(diffInputs).toHaveLength(1);
  });

  it('ignores a step of another session, a step with no files and a step without the field', async () => {
    const { streams, diffInputs, calls } = withOpenSession();
    emit(streams, 'session.step.ended', stepEnded('ses_other', ['src/a.ts']));
    emit(streams, 'session.step.ended', stepEnded('ses_1', []));
    emit(streams, 'session.step.ended', stepEnded('ses_1'));
    await flush();
    await flush();
    expect(diffInputs).toEqual([]);
    expect(calls).not.toContain('message.list.user');
  });

  it('reloads on any revert event of the open session, and not on those of another', async () => {
    const { streams, diffInputs } = withOpenSession();
    emit(streams, 'session.revert.staged', { sessionID: 'ses_other', revert: { messageID: 'm' } });
    await flush();
    expect(diffInputs).toEqual([]);
    for (const [type, data] of [
      // `msg_2` is the second user message: the range then stops at `msg_1` (issue #32).
      ['session.revert.staged', { sessionID: 'ses_1', revert: { messageID: 'msg_2' } }],
      ['session.revert.cleared', { sessionID: 'ses_1' }],
      ['session.revert.committed', { sessionID: 'ses_1', to: 'm' }],
    ] as const) {
      const before = diffInputs.length;
      emit(streams, type, data);
      await flush();
      await flush();
      expect(diffInputs.length, type).toBe(before + 1);
    }
  });

  it('turns a burst of steps into at most two loads', async () => {
    const { streams, diffInputs } = withOpenSession();
    for (let i = 0; i < 5; i++) {
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    }
    await flush();
    await flush();
    await flush();
    expect(diffInputs.length).toBeGreaterThanOrEqual(1);
    expect(diffInputs.length).toBeLessThanOrEqual(2);
  });

  it('sends the held list again right after the next snapshot', async () => {
    const { controller, posted, streams } = withOpenSession();
    emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    await flush();
    await flush();
    posted.length = 0;
    await controller.onWebviewReady();
    const kinds = posted.map((m) => m.type);
    expect(kinds.indexOf('session.diff')).toBeGreaterThan(kinds.indexOf('snapshot'));
    expect(diffLists(posted)).toHaveLength(1);
  });

  it('forgets the list when the open session is deleted', async () => {
    const { controller, streams } = withOpenSession();
    emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    await flush();
    await flush();
    emit(streams, 'session.deleted', { sessionID: 'ses_1' });
    await flush();
    await expect(controller.diffOriginal('ses_1', 'src/a.ts')).rejects.toMatchObject({
      name: 'DiffNotListed',
    });
  });

  it('forgets the list when the server goes away', async () => {
    const { controller, streams } = withOpenSession();
    emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
    await flush();
    await flush();
    controller.onServerState({ kind: 'stopped' });
    await expect(controller.diffOriginal('ses_1', 'src/a.ts')).rejects.toMatchObject({
      name: 'DiffNotListed',
    });
  });

  describe('session.diff.open', () => {
    const open = (path: string, sessionID = 'ses_1'): WebviewToHost => ({
      type: 'session.diff.open',
      sessionID,
      path,
    });
    /** The notices posted, as `code`s. */
    const noticeCodes = (posted: HostToWebview[]) =>
      posted.flatMap((m) => (m.type === 'notice' ? [m.error.code] : []));

    it('opens the diff of a listed path with the absolute path of the served folder', async () => {
      const { editor, calls } = fakeEditor();
      const { controller, streams, logs } = withOpenSession(
        [rowFor('src/a.ts', 'deleted')],
        editor,
      );
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
      await flush();
      await flush();
      await controller.handle(open('src/a.ts'));
      expect(calls).toEqual([
        [
          'openDiff',
          {
            sessionID: 'ses_1',
            path: 'src/a.ts',
            absolute: absolute('src/a.ts'),
            status: 'deleted',
            binary: false,
            side: 'before',
          },
        ],
      ]);
      expect(logs).toContain('info: diff opened (deleted)');
    });

    it('refuses what was not listed, with a notice and a log line that carries no path', async () => {
      const { editor, calls } = fakeEditor();
      const { controller, streams, logs, posted } = withOpenSession(
        [rowFor('src/a.ts'), rowFor('../outside.ts')],
        editor,
      );
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
      await flush();
      await flush();
      const wanted = ['src/other.ts', '../outside.ts', 'C:\\Windows\\win.ini', '/etc/passwd'];
      for (const target of wanted) await controller.handle(open(target));
      expect(calls).toEqual([]);
      expect(noticeCodes(posted)).toEqual(wanted.map(() => 'DiffNotListed'));
      expect(logs.filter((l) => l === 'warn: diff open refused: not listed')).toHaveLength(4);
      const everything = logs.join('\n');
      for (const secret of ['other.ts', 'outside.ts', 'win.ini', 'passwd']) {
        expect(everything, secret).not.toContain(secret);
      }
    });

    it('refuses a listed path asked for another session, and any path while nothing is listed', async () => {
      const { editor, calls } = fakeEditor();
      const { controller, streams, logs } = withOpenSession(undefined, editor);
      await controller.handle(open('src/a.ts'));
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
      await flush();
      await flush();
      await controller.handle(open('src/a.ts', 'ses_other'));
      expect(calls).toEqual([]);
      expect(logs.filter((l) => l === 'warn: diff open refused: session not open')).toHaveLength(2);
    });

    it('says so when the editor opened the file instead of a diff', async () => {
      const { editor } = fakeEditor({ diffOutcome: 'file' });
      const { controller, streams, posted, logs } = withOpenSession([rowFor('logo.png')], editor);
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['logo.png']));
      await flush();
      await flush();
      await controller.handle(open('logo.png'));
      expect(noticeCodes(posted)).toEqual(['NoTextDiff']);
      expect(logs).toContain('info: diff opened (modified, file only)');
    });

    it('turns an editor failure into a warning notice', async () => {
      const failure = Object.assign(new Error('That file is not on disk any more'), {
        name: 'FileNotFound',
      });
      const { editor } = fakeEditor({ failWith: failure });
      const { controller, streams, posted, logs } = withOpenSession(undefined, editor);
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
      await flush();
      await flush();
      await controller.handle(open('src/a.ts'));
      expect(posted.at(-1)).toMatchObject({
        type: 'notice',
        level: 'warning',
        error: { code: 'FileNotFound' },
      });
      expect(logs.some((l) => l.startsWith('warn: session.diff.open failed: FileNotFound'))).toBe(
        true,
      );
    });
  });

  describe('diffOriginal', () => {
    it('rebuilds the old text from the complete patch of the range', async () => {
      const { controller, streams, diffInputs } = withOpenSession();
      emit(streams, 'session.step.ended', stepEnded('ses_1', ['src/a.ts']));
      await flush();
      await flush();
      expect(await controller.diffOriginal('ses_1', 'src/a.ts')).toBe('one\ntwo\n');
      expect(diffInputs.at(-1)).toEqual({ sessionID: 'ses_1', from: 'msg_1', to: 'msg_2' });
    });

    it('rejects a path that is not listed', async () => {
      const { controller } = withOpenSession();
      await expect(controller.diffOriginal('ses_1', 'src/a.ts')).rejects.toMatchObject({
        name: 'DiffNotListed',
      });
    });
  });
});

// ---------------------------------------------------------------------------------------------
// E7-message-revert (issue #32): revert from a user message.
//
// Protects: the host refusing to stage from anything but a USER message of the OPEN session before
// the server rewrites a single file; the state reaching the webview once, in the snapshot and as
// `session.revert`; a committed revert clearing the webview through a snapshot and NEVER through an
// empty `session.revert` first (the hidden messages would flash back); the only confirmation being
// the "Discard for good" modal; the boundary bounding the "Changed files" range; and the whitelist
// of the "what the revert undid" diffs. Provenance: a FAKE client with hand-made `SessionRevert`
// rows (the real client over HTTP is `chatController.e2e.test.ts`; the real server, only with an
// empty `files`, is `realOpencode.test.ts`). `sessionRevert.test.ts` has the module's own logic.
// ---------------------------------------------------------------------------------------------
describe('message revert (issue #32)', () => {
  const userMessage = (id: string): SessionMessageInfo =>
    wire<SessionMessageInfo>(
      JSON.stringify({ id, type: 'user', text: 'hi', time: { created: 1 } }),
    );
  const undone: FileDiffInfo = {
    file: 'src/a.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n',
  };
  /** A running controller with `ses_1` open, two user messages and a client that stages `msg_2`. */
  function withOpenSession(
    options: Parameters<typeof fakeApi>[0] = {},
    editor?: EditorActions,
    discard?: () => Promise<boolean>,
  ) {
    const api = fakeApi({
      sessions: ['ses_1'],
      userMessages: [userMessage('msg_1'), userMessage('msg_2')],
      stageImpl: (input) => Promise.resolve({ messageID: input.messageID, files: [undone] }),
      ...options,
    });
    const ctl = setup(api.api, 'ses_1', editor, undefined, undefined, discard);
    ctl.controller.onServerState(RUNNING);
    return { ...api, ...ctl };
  }
  const stage = (messageID = 'msg_2', sessionID = 'ses_1'): WebviewToHost => ({
    type: 'session.revert.stage',
    requestId: 'r1',
    sessionID,
    messageID,
  });
  const revertPosts = (posted: HostToWebview[]) =>
    posted.flatMap((m) => (m.type === 'session.revert' ? [m] : []));
  const mapped = {
    path: 'src/a.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    binary: false,
    tooLarge: false,
  };

  it('refuses a message that is not a user one, and a session that is not open, without staging', async () => {
    const { controller, posted, reverts, logs } = withOpenSession({
      messageTypes: { msg_a: 'assistant' },
    });
    await controller.handle(stage('msg_a'));
    await controller.handle(stage('msg_2', 'ses_other'));
    expect(reverts).toEqual([]);
    expect(posted.filter((m) => m.type === 'request.result')).toMatchObject([
      { requestId: 'r1', error: { code: 'NotAUserMessage' } },
      { requestId: 'r1', error: { code: 'SessionNotOpen' } },
    ]);
    expect(logs).toContain('warn: revert refused: not a user message');
    expect(logs).toContain('warn: revert refused: session not open');
  });

  it('answers the server error of a busy session or an unknown message as the result', async () => {
    const busy = withOpenSession({ revertError: { _tag: 'SessionBusyError', sessionID: 'ses_1' } });
    await busy.controller.handle(stage());
    expect(busy.posted.at(-1)).toMatchObject({
      type: 'request.result',
      error: { code: 'SessionBusyError' },
    });
    expect(revertPosts(busy.posted)).toEqual([]);
    const unknown = withOpenSession({ messageTypes: { msg_x: 'unknown' } });
    await unknown.controller.handle(stage('msg_x'));
    expect(unknown.reverts).toEqual([]);
    expect(unknown.posted.at(-1)).toMatchObject({ error: { code: 'MessageNotFoundError' } });
  });

  it('stages from a user message: publishes the state once and bounds the changed files', async () => {
    const { controller, posted, logs, reverts, diffInputs } = withOpenSession({
      diffImpl: () => Promise.resolve([]),
    });
    await controller.handle(stage());
    await flush();
    await flush();
    expect(reverts).toEqual(['stage msg_2']);
    expect(revertPosts(posted)).toEqual([
      {
        type: 'session.revert',
        sessionID: 'ses_1',
        revert: { messageID: 'msg_2', files: [mapped] },
      },
    ]);
    expect(posted.filter((m) => m.type === 'request.result')).toEqual([
      { type: 'request.result', requestId: 'r1' },
    ]);
    expect(logs).toContain('info: revert staged for ses_1: 1 files');
    // The range stops at the user message before the boundary (`msg_1`), one turn only.
    expect(diffInputs.at(-1)).toEqual({ sessionID: 'ses_1', from: 'msg_1', context: 0 });
  });

  // Defends against a resync that cannot read the open row (not in the list of 50 and `session.get`
  // failing) clearing a revert the server still has (review W2). Fake client: the failing read is
  // fabricated; no real server was made to fail like that.
  it('keeps the held revert in the snapshot when the open row cannot be read', async () => {
    let failGet = false;
    const { controller, snapshots } = withOpenSession({
      listImpl: () => Promise.resolve({ data: [], cursor: {} }),
      getImpl: (sessionID) =>
        failGet ? Promise.reject(new Error('down')) : Promise.resolve(sessionInfo(sessionID)),
    });
    await controller.handle(stage());
    await flush();
    failGet = true;
    await controller.onWebviewReady();
    expect(snapshots().at(-1)?.open?.revert).toMatchObject({ messageID: 'msg_2' });
  });

  it('does not repeat the state when the staged event follows the answer, and ignores another session', async () => {
    const { controller, posted, streams } = withOpenSession();
    await controller.handle(stage());
    emit(streams, 'session.revert.staged', {
      sessionID: 'ses_1',
      revert: { messageID: 'msg_2', files: [undone] },
    });
    emit(streams, 'session.revert.staged', { sessionID: 'ses_other', revert: { messageID: 'x' } });
    emit(streams, 'session.revert.cleared', { sessionID: 'ses_other' });
    await flush();
    await flush();
    expect(revertPosts(posted)).toHaveLength(1);
  });

  it('clears the state when the server says cleared, with an absent revert', async () => {
    const { controller, posted, streams } = withOpenSession();
    await controller.handle(stage());
    emit(streams, 'session.revert.cleared', { sessionID: 'ses_1' });
    await flush();
    await flush();
    expect(revertPosts(posted).at(-1)).toEqual({ type: 'session.revert', sessionID: 'ses_1' });
  });

  it('takes the revert of the session row into the snapshot, without a second message', async () => {
    const { controller, posted, snapshots } = withOpenSession({
      rowRevert: { messageID: 'msg_2', files: [undone] },
    });
    await controller.onWebviewReady();
    expect(snapshots().at(-1)?.open?.revert).toEqual({ messageID: 'msg_2', files: [mapped] });
    expect(revertPosts(posted)).toEqual([]);
  });

  it('a committed revert resyncs and never posts an empty session.revert first', async () => {
    const { controller, posted, streams, snapshots } = withOpenSession({
      rowRevert: { messageID: 'msg_2', files: [] },
    });
    await controller.onWebviewReady();
    posted.length = 0;
    emit(streams, 'session.revert.committed', { sessionID: 'ses_1', to: 'msg_2' });
    await flush();
    await flush();
    expect(revertPosts(posted)).toEqual([]);
    // A snapshot arrived after the event: that is what clears the webview.
    expect(snapshots().length).toBeGreaterThan(0);
  });

  describe('Restore and Discard for good', () => {
    const clear: WebviewToHost = {
      type: 'session.revert.clear',
      requestId: 'r2',
      sessionID: 'ses_1',
    };
    const commit: WebviewToHost = {
      type: 'session.revert.commit',
      requestId: 'r3',
      sessionID: 'ses_1',
    };

    it('restores from the answer, without waiting for the event', async () => {
      const { controller, posted, reverts, logs } = withOpenSession();
      await controller.handle(stage());
      await controller.handle(clear);
      expect(reverts).toEqual(['stage msg_2', 'clear']);
      expect(revertPosts(posted).at(-1)).toEqual({ type: 'session.revert', sessionID: 'ses_1' });
      expect(logs).toContain('info: revert cleared for ses_1');
      expect(posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r2' });
    });

    it('asks with the native modal and commits only on yes', async () => {
      const yes = withOpenSession({}, undefined, () => Promise.resolve(true));
      await yes.controller.handle(commit);
      expect(yes.discardAsked()).toBe(1);
      expect(yes.reverts).toEqual(['commit']);
      const no = withOpenSession({}, undefined, () => Promise.resolve(false));
      await no.controller.handle(commit);
      expect(no.discardAsked()).toBe(1);
      expect(no.reverts).toEqual([]);
      expect(no.logs).toContain('info: revert commit cancelled ses_1');
      expect(no.posted.at(-1)).toEqual({ type: 'request.result', requestId: 'r3' });
    });

    it('forgets the revert and resyncs after a commit, and refuses another session', async () => {
      const { controller, posted, snapshots, logs } = withOpenSession();
      await controller.handle(stage());
      const before = snapshots().length;
      await controller.handle(commit);
      await flush();
      await flush();
      expect(snapshots().length).toBeGreaterThan(before);
      expect(snapshots().at(-1)?.open?.revert).toBeUndefined();
      posted.length = 0;
      await controller.handle({ ...commit, sessionID: 'ses_other' });
      expect(posted).toMatchObject([{ error: { code: 'SessionNotOpen' } }]);
      expect(logs).toContain('warn: revert refused: session not open');
    });

    it('a prompt sent with a revert prepared forgets it and resyncs', async () => {
      const { controller, snapshots, logs } = withOpenSession();
      await controller.handle(stage());
      const before = snapshots().length;
      await controller.handle({
        type: 'prompt.send',
        requestId: 'r9',
        text: 'next',
        delivery: 'queue',
        files: [],
      });
      await flush();
      await flush();
      expect(snapshots().length).toBeGreaterThan(before);
      expect(logs).toContain('info: prompt accepted for ses_1 (input msg_in)');
    });
  });

  describe('session.revert.open', () => {
    const open = (path: string, sessionID = 'ses_1'): WebviewToHost => ({
      type: 'session.revert.open',
      sessionID,
      path,
    });

    it('opens the diff of a file the revert undid and refuses one it did not list', async () => {
      const { editor, calls } = fakeEditor();
      const { controller, logs, posted } = withOpenSession({}, editor);
      await controller.handle(stage());
      await controller.handle(open('src/never.ts'));
      await controller.handle(open('../outside.ts'));
      await controller.handle(open('src/a.ts', 'ses_other'));
      expect(calls).toEqual([]);
      expect(logs.filter((l) => l === 'warn: revert diff open refused: not listed')).toHaveLength(
        2,
      );
      expect(logs).toContain('warn: revert diff open refused: session not open');
      expect(logs.join('\n')).not.toContain('never.ts');
      await controller.handle(open('src/a.ts'));
      expect(calls).toEqual([
        [
          'openDiff',
          {
            sessionID: 'ses_1',
            path: 'src/a.ts',
            absolute: path.resolve(SERVER.folder, 'src/a.ts'),
            status: 'modified',
            binary: false,
            side: 'reverted',
          },
        ],
      ]);
      expect(logs).toContain('info: revert diff opened (modified)');
      expect(posted.filter((m) => m.type === 'notice')).toHaveLength(3);
    });

    it('rebuilds the text before the revert from the patch the stage answered', async () => {
      const { controller } = withOpenSession();
      await expect(controller.revertedOriginal('ses_1', 'src/a.ts')).rejects.toMatchObject({
        name: 'DiffNotListed',
      });
      await controller.handle(stage());
      expect(await controller.revertedOriginal('ses_1', 'src/a.ts')).toBe('one\ntwo\n');
    });
  });
});

/**
 * Protects against (issue #33): the command list leaving the catalog when `command.list` fails
 * (or the catalog failing because of it); `command.updated` not reloading it; a command sent as a
 * plain prompt, or with the whole `/x args` as text; an unlisted name reaching the server or
 * creating an empty session; a mention surviving into a command (the template rewrites the text,
 * so its offsets would lie: decision P9); and a server refusal losing its tag in the
 * `request.result`. SYNTHETIC: a fake client with hand-made `CommandInfo`; the wire shapes are
 * covered by `chatController.e2e.test.ts` and the fake-server integration suite.
 */
describe('slash commands (issue #33)', () => {
  type PromptSend = Extract<WebviewToHost, { type: 'prompt.send' }>;
  const send = (extra: Partial<PromptSend> = {}): PromptSend => ({
    type: 'prompt.send',
    requestId: 'r1',
    text: '',
    delivery: 'queue',
    files: [],
    ...extra,
  });
  const catalogs = (posted: HostToWebview[]) =>
    posted.flatMap((m) => (m.type === 'catalog' ? [m.catalog] : []));
  const lastResult = (posted: HostToWebview[]) =>
    posted.filter((m) => m.type === 'request.result').at(-1);

  it('publishes the commands in the catalog, mapped to name and optional description', async () => {
    const { api } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.loadCatalog();
    expect(catalogs(posted).at(-1)?.commands).toEqual([
      { name: 'init', description: 'guided AGENTS.md setup' },
      { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
      { name: 'docs/hello' },
    ]);
  });

  it('publishes an empty list as [], not as absent', async () => {
    const { api } = fakeApi({ commands: [] });
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.loadCatalog();
    expect(catalogs(posted).at(-1)?.commands).toEqual([]);
    expect(logs).toContain('info: catalog loaded (2 models, 2 agents, 0 commands)');
  });

  it('a failing command.list still publishes models and agents, without commands, and warns', async () => {
    const { api } = fakeApi({ commandListError: { _tag: 'ServerError', message: 'boom' } });
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.loadCatalog();
    const catalog = catalogs(posted).at(-1);
    expect(catalog?.models.map((m) => m.id)).toEqual(['big-pickle', 'glm-5.3-flash-free']);
    expect(catalog?.commands).toBeUndefined();
    expect(logs).toContain('warn: command list failed: ServerError: boom');
    expect(logs).toContain('info: catalog loaded (2 models, 2 agents, no commands)');
  });

  it('a later failing command.list keeps the commands of the previous catalog', async () => {
    let failing = false;
    const fake = fakeApi();
    const api: ChatApi = {
      ...fake.api,
      command: {
        list: (input) =>
          failing ? Promise.reject(new Error('down')) : fake.api.command.list(input),
      },
    };
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.loadCatalog();
    failing = true;
    await controller.loadCatalog();
    expect(catalogs(posted)).toHaveLength(2);
    expect(
      catalogs(posted)
        .at(-1)
        ?.commands?.map((c) => c.name),
    ).toEqual(['init', 'review', 'docs/hello']);
  });

  // Sergio's decision of 28/10/2026 after a real opencode 2.0.32 answered `[]` to its first
  // `command.list`: re-read ONLY that call after 1, 2 and 4 s. SYNTHETIC: the fake answers from a
  // queue of lists; fake timers stand in for the waits.
  describe('retry of an empty list', () => {
    /** An api whose `command.list` answers the given lists in order (the last one repeats). */
    const sequence = (...lists: CommandInfo[][]) => {
      const fake = fakeApi();
      let reads = 0;
      const api: ChatApi = {
        ...fake.api,
        command: {
          list: () => {
            const data = lists[Math.min(reads, lists.length - 1)] ?? [];
            reads += 1;
            return Promise.resolve({ location: LOCATION, data });
          },
        },
      };
      return { api, reads: () => reads };
    };
    const withTimers = async (body: () => Promise<void>) => {
      vi.useFakeTimers();
      try {
        await body();
      } finally {
        vi.useRealTimers();
      }
    };

    it('[] then [] then a list: the list is published at the second retry, with no full reload', async () => {
      await withTimers(async () => {
        const { api, reads } = sequence([], [], [{ name: 'hello' }]);
        const { controller, posted, logs } = setup(api);
        controller.onServerState(RUNNING);
        await controller.loadCatalog();
        expect(catalogs(posted).at(-1)?.commands).toEqual([]);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(reads()).toBe(2);
        expect(catalogs(posted)).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(reads()).toBe(3);
        expect(catalogs(posted).at(-1)?.commands).toEqual([{ name: 'hello' }]);
        expect(catalogs(posted).at(-1)?.models).toHaveLength(2);
        expect(logs).toContain('info: commands loaded after retry 2 (1 commands)');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(reads()).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    it('three empty answers in a row: it stops, with no more reads', async () => {
      await withTimers(async () => {
        const { api, reads } = sequence([]);
        const { controller, logs } = setup(api);
        controller.onServerState(RUNNING);
        await controller.loadCatalog();
        await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
        expect(reads()).toBe(4);
        expect(logs).toContain('info: command list still empty after 3 retries');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads()).toBe(4);
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    it('stopping the server halfway leaves no timer and no later read', async () => {
      await withTimers(async () => {
        const { api, reads } = sequence([]);
        const { controller } = setup(api);
        controller.onServerState(RUNNING);
        await controller.loadCatalog();
        expect(vi.getTimerCount()).toBe(1);
        controller.onServerState({ kind: 'stopped' });
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads()).toBe(1);
      });
    });

    // Protects against the race of review C1 (Engram #1423): clearing the timer does not stop a
    // re-read already awaiting the server. SYNTHETIC: the second answer is held by hand. Mutated:
    // without the generation comparison in `retryCommands` this test fails (VERIFIED 28/10/2026,
    // Windows 11: the stale list overwrote the fresh one).
    it('a full reload while a retry is in flight: the new list stays and nothing else is read', async () => {
      await withTimers(async () => {
        const fake = fakeApi();
        let reads = 0;
        let releaseOld: (() => void) | undefined;
        const api: ChatApi = {
          ...fake.api,
          command: {
            list: () => {
              reads += 1;
              if (reads === 2) {
                // The retry: held until the test lets it answer, with an OLDER list.
                return new Promise((resolve) => {
                  releaseOld = () => {
                    resolve({ location: LOCATION, data: [{ name: 'old' }] });
                  };
                });
              }
              return Promise.resolve({
                location: LOCATION,
                data: reads === 1 ? [] : [{ name: 'fresh' }],
              });
            },
          },
        };
        const { controller, posted, logs } = setup(api);
        controller.onServerState(RUNNING);
        await controller.loadCatalog();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(reads).toBe(2); // the retry is in flight
        await controller.loadCatalog(); // e.g. `command.updated`: a full load publishes the fresh list
        expect(catalogs(posted).at(-1)?.commands).toEqual([{ name: 'fresh' }]);
        releaseOld?.();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(catalogs(posted).at(-1)?.commands).toEqual([{ name: 'fresh' }]);
        expect(catalogs(posted)).toHaveLength(2);
        expect(reads).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
        expect(logs.some((l) => l.includes('after retry'))).toBe(false);
      });
    });

    // Protects the other two exits of `retryCommands` guarded by `stale()` (review 2, W-C, Engram
    // #1427): a retry held across a full reload that comes back EMPTY must not reschedule or log
    // "still empty", and one that REJECTS must not write the warn. SYNTHETIC: the held answer is
    // settled by hand. Mutated 29/10/2026 (Windows 11): without `if (stale()) return;` in the catch
    // the second test fails (the warn is written); without `stale() ||` in the success exit the
    // first fails (a timer is left and a fourth read happens).
    describe.each([
      { name: 'a stale read that returns [] does not schedule another read', throws: false },
      { name: 'a stale read that throws writes no warn and schedules nothing', throws: true },
    ])('stale retry outcome', ({ name, throws }) => {
      it(name, async () => {
        await withTimers(async () => {
          const fake = fakeApi();
          let reads = 0;
          let release: (() => void) | undefined;
          const api: ChatApi = {
            ...fake.api,
            command: {
              list: () => {
                reads += 1;
                if (reads === 2) {
                  return new Promise((resolve, reject) => {
                    release = () => {
                      if (throws) reject(new Error('late failure'));
                      else resolve({ location: LOCATION, data: [] });
                    };
                  });
                }
                return Promise.resolve({
                  location: LOCATION,
                  data: reads === 1 ? [] : [{ name: 'fresh' }],
                });
              },
            },
          };
          const { controller, posted, logs } = setup(api);
          controller.onServerState(RUNNING);
          await controller.loadCatalog();
          await vi.advanceTimersByTimeAsync(1_000);
          expect(reads).toBe(2);
          await controller.loadCatalog();
          const before = logs.length;
          release?.();
          await vi.advanceTimersByTimeAsync(60_000);
          expect(reads).toBe(3);
          expect(vi.getTimerCount()).toBe(0);
          expect(catalogs(posted).at(-1)?.commands).toEqual([{ name: 'fresh' }]);
          expect(logs.slice(before)).toEqual([]);
        });
      });
    });

    it('a list that is not empty from the start is not retried', async () => {
      await withTimers(async () => {
        const { api, reads } = sequence([{ name: 'init' }]);
        const { controller } = setup(api);
        controller.onServerState(RUNNING);
        await controller.loadCatalog();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads()).toBe(1);
      });
    });
  });

  it('command.updated reloads the catalog', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'command.updated', {});
    await flush();
    await flush();
    expect(calls.filter((c) => c === 'command.list').length).toBeGreaterThanOrEqual(1);
  });

  it('runs the command with session.command, not session.prompt: name, arguments, queue', async () => {
    const { api, calls, commandRuns, creates } = fakeApi();
    const { controller, posted, logs } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(send({ command: 'docs/hello', text: 'Ana' }));
    expect(calls).toContain('session.command');
    expect(calls).not.toContain('session.prompt');
    expect(creates).toEqual([{}]);
    expect(commandRuns).toEqual([
      { sessionID: 'ses_new', name: 'docs/hello', text: 'Ana', delivery: 'queue' },
    ]);
    expect(lastResult(posted)).toEqual({ type: 'request.result', requestId: 'r1' });
    expect(logs).toContain('info: command accepted /docs/hello for ses_new');
  });

  it('accepts a command with empty arguments (/init alone)', async () => {
    const { api, commandRuns } = fakeApi();
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(send({ command: 'init' }));
    expect(commandRuns).toMatchObject([{ name: 'init', text: '' }]);
  });

  it('applies the chosen agent and model BEFORE the command, as it does for a prompt', async () => {
    const { api, calls, switches } = fakeApi({ sessions: ['ses_old'] });
    const { controller } = setup(api, 'ses_old');
    controller.onServerState(RUNNING);
    calls.length = 0;
    await controller.handle(
      send({
        sessionID: 'ses_old',
        command: 'init',
        agent: 'plan',
        model: { providerID: 'opencode', id: 'glm-5.3-flash-free' },
      }),
    );
    expect(switches).toEqual(['agent:plan', 'model:opencode/glm-5.3-flash-free']);
    expect(calls.filter((c) => c === 'session.command' || c.startsWith('session.switch'))).toEqual([
      'session.switchAgent',
      'session.switchModel',
      'session.command',
    ]);
  });

  it('refuses an unlisted name: CommandUnavailable, no server call, no session, catalog reloaded', async () => {
    const { api, calls, creates } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(send({ command: 'nope', text: 'x' }));
    expect(lastResult(posted)).toMatchObject({
      requestId: 'r1',
      error: {
        code: 'CommandUnavailable',
        message: 'The command /nope is not available on this server',
      },
    });
    expect(creates).toEqual([]);
    expect(calls).not.toContain('session.command');
    expect(calls).not.toContain('session.prompt');
    await flush();
    await flush();
    expect(calls.filter((c) => c === 'command.list')).toHaveLength(2);
  });

  it('refuses a command when the list could not be read at all', async () => {
    const { api, calls } = fakeApi({ commandListError: { _tag: 'ServerError', message: 'x' } });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(send({ command: 'init' }));
    expect(lastResult(posted)).toMatchObject({ error: { code: 'CommandUnavailable' } });
    expect(calls).not.toContain('session.command');
  });

  it('sends the files WITHOUT their mention when there is a command (decision P9)', async () => {
    const { api, commandRuns, prompts } = fakeApi({
      findImpl: () =>
        Promise.resolve({ location: LOCATION, data: [{ path: 'src/a.ts', type: 'file' }] }),
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({ type: 'files.search', requestId: 's1', query: 'a' });
    const found = posted.flatMap((m) => (m.type === 'files.found' ? m.files : []));
    const file = found[0];
    if (file === undefined) throw new Error('the fake search found no file');
    await controller.handle(
      send({
        command: 'review',
        text: '@src/a.ts',
        files: [{ ...file, mention: { start: 0, end: 9, text: '@src/a.ts' } }],
      }),
    );
    expect(prompts).toHaveLength(0);
    expect(commandRuns).toHaveLength(1);
    expect(commandRuns[0]?.files).toHaveLength(1);
    expect(commandRuns[0]?.files?.[0]).not.toHaveProperty('mention');
  });

  it('keeps the AttachmentRejected rule for a file the host never emitted', async () => {
    const { api, calls } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle(
      send({ command: 'init', files: [{ uri: 'file:///etc/passwd', name: 'passwd' }] }),
    );
    expect(lastResult(posted)).toMatchObject({ error: { code: 'AttachmentRejected' } });
    expect(calls).not.toContain('session.command');
  });

  it.each(['CommandNotFoundError', 'CommandExecutionError'])(
    'answers %s with its tag when the server throws it',
    async (tag) => {
      const { api } = fakeApi({ commandError: { _tag: tag, command: 'init', message: 'refused' } });
      const { controller, posted } = setup(api);
      controller.onServerState(RUNNING);
      await controller.handle(send({ command: 'init' }));
      expect(lastResult(posted)).toMatchObject({
        requestId: 'r1',
        error: { code: tag, message: 'refused' },
      });
    },
  );
});

// Issue #77, delivery E3 (`E9-sessions-sidebar`, phase 1): what the controller does for the native
// Sessions tree through the optional `deps.sessionList` sink, and the pane-less cores the tree
// shares with the webview's messages. Provenance: the same FAKE client as the rest of the file
// (hand-made rows; the tree's read is told apart from the panes' by `parentID: null`), so it
// proves the controller's logic, not the contract with a real server; the wiring against a real
// client and cursor is `chatController.e2e.test.ts` ("pages the tree through the cursor of the
// synthetic server").
describe('the Sessions tree sink (issue #77)', () => {
  /** A sink that records what the controller tells it. */
  function recordingSink() {
    const resets: SessionListPage[] = [];
    const appends: Array<{ ids: string[]; hasMore: boolean }> = [];
    const events: SessionListEvent[] = [];
    const connections: ConnectionState[] = [];
    const failures: string[] = [];
    const sink: SessionListSink = {
      reset: (page) => {
        resets.push(page);
      },
      failed: () => {
        failures.push('failed');
      },
      append: (rows, hasMore) => {
        appends.push({ ids: rows.map((row) => row.id), hasMore });
      },
      event: (message) => {
        events.push(message);
      },
      connection: (connection) => {
        connections.push(connection);
      },
    };
    return { sink, resets, appends, events, connections, failures };
  }

  /** A controller with `sink` wired as `deps.sessionList` (the seventh argument of `setup`). */
  const withSink = (api: ChatApi, sink: SessionListSink) =>
    setup(api, undefined, undefined, undefined, undefined, undefined, sink);

  /** A promise the test settles by hand, to hold a read while the stream speaks. */
  function deferred<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  const isTreeRead = (input?: SessionListInput): boolean => input?.parentID === null;
  const empty: SessionsResponse = { data: [], cursor: {} };
  /** Rejects with a server error BODY (not an Error), like the real client. */
  const failWithServerError = (): Promise<never> =>
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    Promise.reject({ _tag: 'ServerError', message: 'boom' });

  it('still makes the four reads and no extra call without a sink', async () => {
    const { api, calls, listInputs } = fakeApi({ sessions: ['ses_a'] });
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    await controller.resync();
    await controller.loadMoreSessions();
    expect(calls.filter((call) => call.startsWith('session.list'))).toEqual(['session.list']);
    expect(calls.filter((call) => call === 'session.active')).toHaveLength(1);
    expect(calls.filter((call) => call === 'permission.request.list')).toHaveLength(1);
    expect(calls.filter((call) => call === 'form.list')).toHaveLength(1);
    expect(listInputs).toEqual([{ directory: SERVER.folder, order: 'desc', limit: 50 }]);
  });

  it('reads the roots of the tree in the full resync and reports them, statuses merged', async () => {
    const gate = deferred<void>();
    const { api, listInputs } = fakeApi({
      active: { ses_r1: { type: 'running' } },
      listImpl: async (input) => {
        if (!isTreeRead(input)) return empty;
        await gate.promise;
        return { data: pageOf(2, 'ses_r'), cursor: { next: 'CUR1' } };
      },
    });
    const { sink, resets, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    const done = controller.resync();
    await flush();
    // The stream says ses_r0 started AFTER the read began: it must show as busy in the reset.
    emit(streams, 'session.execution.started', { sessionID: 'ses_r0' });
    gate.resolve();
    await done;
    expect(listInputs.filter(isTreeRead)).toEqual([
      { directory: SERVER.folder, order: 'desc', limit: 50, parentID: null },
    ]);
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({
      folder: SERVER.folder,
      hasMore: false,
      statuses: { ses_r0: { type: 'busy' }, ses_r1: { type: 'busy' } },
    });
    expect(resets[0]?.rows.map((row) => row.id)).toEqual(['ses_r0', 'ses_r1']);
    expect(events).toMatchObject([
      { type: 'session.status', sessionID: 'ses_r0', status: { type: 'busy' } },
    ]);
  });

  it('leaves out of the tree a session deleted during the read', async () => {
    const gate = deferred<void>();
    const { api } = fakeApi({
      active: { ses_r1: { type: 'running' } },
      listImpl: async (input) => {
        if (!isTreeRead(input)) return empty;
        await gate.promise;
        return { data: pageOf(2, 'ses_r'), cursor: {} };
      },
    });
    const { sink, resets, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    const done = controller.resync();
    await flush();
    emit(streams, 'session.deleted', { sessionID: 'ses_r1' });
    gate.resolve();
    await done;
    expect(resets[0]?.rows.map((row) => row.id)).toEqual(['ses_r0']);
    expect(resets[0]?.statuses).toEqual({});
    expect(events).toEqual([{ type: 'session.removed', sessionID: 'ses_r1' }]);
  });

  // Protects B1 of review 1: the tree's reset was gated by the panes' staleness guard, so a tab
  // becoming ready (a one-pane resync) while a full resync was reading left the tree in "Loading
  // sessions…" until the next full resync. Fake client with a gate on the tree's read.
  it('a pane resync during the full resync does not leave the tree loading', async () => {
    const gate = deferred<void>();
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (!isTreeRead(input)) return empty;
        await gate.promise;
        return { data: pageOf(2, 'ses_r'), cursor: {} };
      },
    });
    const { sink, resets } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    const full = controller.resync();
    await flush();
    await controller.resync([controller.pane]); // the tab became ready meanwhile
    gate.resolve();
    await full;
    expect(resets).toHaveLength(1);
    expect(resets[0]?.rows.map((row) => row.id)).toEqual(['ses_r0', 'ses_r1']);
  });

  // The other side of B1: a NEWER full resync is the only thing that may drop the tree's half.
  it('drops the tree page of a full resync that a newer full resync overtook', async () => {
    const gates = [deferred<void>(), deferred<void>()];
    let reads = 0;
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (!isTreeRead(input)) return empty;
        const mine = gates[reads];
        reads += 1;
        await mine?.promise;
        return { data: pageOf(reads, 'ses_r'), cursor: {} };
      },
    });
    const { sink, resets } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    const first = controller.resync();
    await flush();
    const second = controller.resync();
    await flush();
    gates[1]?.resolve();
    await second;
    gates[0]?.resolve();
    await first;
    expect(resets).toHaveLength(1);
    expect(resets[0]?.rows).toHaveLength(2);
  });

  // Protects W1 of review 1 (decided by Sergio): a failed fifth read must not leave the tree
  // "loading" for good. Fake client whose tree read rejects; the panes' snapshot must still go out.
  it('reports a failed read of the tree and keeps the panes snapshot', async () => {
    const { api } = fakeApi({
      listImpl: (input) =>
        isTreeRead(input) ? Promise.reject(new Error('boom')) : Promise.resolve(empty),
    });
    const { sink, resets, failures } = recordingSink();
    const { controller, posted } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(failures).toEqual(['failed']);
    expect(resets).toEqual([]);
    expect(posted.some((message) => message.type === 'snapshot')).toBe(true);
  });

  // Protects W1 of review 2: the tree's half was only published from the try, so a failing PANE read
  // (here `form.list` answering a server error, not a transport one) left the tree in "Loading
  // sessions…" until the next full resync. Fake client; the sink must hear `failed` exactly once.
  it('reports a failed tree when a read of the panes fails with a server error', async () => {
    const { api } = fakeApi({ formListError: { _tag: 'ServerError', message: 'boom' } });
    const { sink, resets, failures } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(failures).toEqual(['failed']);
    expect(resets).toEqual([]);
  });

  // Protects #111: the catch told the sink `failed()` for ANY non-transport error, so a pane read
  // that failed AFTER the five reads answered (here the open session's `message.list`) showed the
  // tree as failed although its own page was read. Fake client, synthetic server error; the tree
  // must get its page and no `failed`, and the pane still reports its error.
  it('publishes the tree page when a pane read fails after the tree was read', async () => {
    const { api } = fakeApi({
      sessions: ['ses_a'],
      messageListImpl: failWithServerError,
    });
    const { sink, resets, failures } = recordingSink();
    const { controller, posted } = setup(
      api,
      'ses_a',
      undefined,
      undefined,
      undefined,
      undefined,
      sink,
    );
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(failures).toEqual([]);
    expect(resets).toHaveLength(1);
    expect(posted.some((message) => message.type === 'notice')).toBe(true);
  });

  // Protects W1 of the delta review of round 2: the failure gate sat AFTER the panes' `dropped()`
  // return, so a full resync overtaken by a pane-only one (a tab becoming ready) whose pane read
  // then failed with a server error left the tree "Loading sessions…". Fake client, synthetic
  // (the first pane-level `session.list` is held, then rejected by hand while the pane-only
  // resync runs); not observed against a real server.
  it('reports a failed tree when a pane-only resync overtakes the full one and a pane read fails', async () => {
    const gate = deferred<void>();
    let held = false;
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (isTreeRead(input)) return empty;
        if (held) return empty;
        held = true;
        await gate.promise;
        return failWithServerError();
      },
    });
    const { sink, resets, failures } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await flush();
    held = false;
    const full = controller.resync();
    await flush();
    await controller.resync([controller.pane]);
    gate.resolve();
    await full;
    expect(failures).toEqual(['failed']);
    expect(resets).toEqual([]);
  });

  // Protects the negative branches of the same gate: a Transport failure is left to the connection
  // state, and a failure of a resync a NEWER full one overtook must not erase that one's tree.
  // Fake client, synthetic errors.
  it('does not report a failed tree for a transport error or for a stale tree stamp', async () => {
    const transport = fakeApi({ formListError: { _tag: 'Transport', message: 'down' } });
    const first = recordingSink();
    const withTransport = withSink(transport.api, first.sink);
    withTransport.controller.onServerState(RUNNING);
    await withTransport.controller.resync();
    expect(first.failures).toEqual([]);

    const gate = deferred<void>();
    let held = false;
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (isTreeRead(input)) return empty;
        if (held) return empty;
        held = true;
        await gate.promise;
        return failWithServerError();
      },
    });
    const { sink, resets, failures } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await flush();
    held = false;
    const older = controller.resync();
    await flush();
    await controller.resync();
    gate.resolve();
    await older;
    expect(failures).toEqual([]);
    expect(resets.length).toBeGreaterThan(0);
  });

  it('does not read the tree again for the resync of one pane', async () => {
    const { api, listInputs } = fakeApi({ sessions: ['ses_a'] });
    const { sink, resets } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(resets).toHaveLength(1);
    await controller.resync([controller.pane]);
    await controller.onWebviewReady();
    expect(resets).toHaveLength(1);
    expect(listInputs.filter(isTreeRead)).toHaveLength(1);
  });

  it('forwards the session events to the sink with no pane open', () => {
    const { api } = fakeApi();
    const { sink, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    controller.detachPane(controller.pane.id);
    emit(streams, 'session.created', { sessionID: 'ses_x', title: 'New one' });
    emit(streams, 'session.execution.failed', {
      sessionID: 'ses_x',
      error: { type: 'unknown', message: 'boom' },
    });
    emit(streams, 'session.deleted', { sessionID: 'ses_x' });
    expect(events.map((event) => event.type)).toEqual([
      'session.upserted',
      'session.status',
      'session.removed',
    ]);
    expect(events[0]).toMatchObject({ session: { id: 'ses_x', title: 'New one' } });
  });

  it('tells the sink every connection state', () => {
    const { api } = fakeApi();
    const { sink, connections } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    streams[0]?.options.onState({ kind: 'connected' });
    controller.onServerState({ kind: 'stopped' });
    expect(connections.map((connection) => connection.state)).toEqual([
      'starting',
      'connected',
      'stopped',
    ]);
  });

  it('keeps the rows of the tree in the mirror when one pane resyncs', async () => {
    const { api } = fakeApi({
      listImpl: (input) =>
        Promise.resolve(isTreeRead(input) ? { data: pageOf(2, 'ses_t'), cursor: {} } : empty),
    });
    const { sink, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    // The snapshot of the single pane seeds the mirror with ITS rows (none here); without the
    // merge rule the rows of the tree would be gone and this rename dropped as an unknown row.
    await controller.resync([controller.pane]);
    emit(streams, 'session.renamed', { sessionID: 'ses_t1', title: 'Renamed' });
    expect(events).toMatchObject([
      { type: 'session.upserted', session: { id: 'ses_t1', title: 'Renamed' } },
    ]);
  });

  it('loads the next page of the tree with the cursor and mirrors it', async () => {
    const { api, listInputs } = fakeApi({
      listImpl: (input) => {
        if (input?.cursor !== undefined) {
          return Promise.resolve({ data: pageOf(1, 'ses_old'), cursor: { next: 'CUR2' } });
        }
        return Promise.resolve(
          isTreeRead(input) ? { data: pageOf(50, 'ses_a'), cursor: { next: 'CUR1' } } : empty,
        );
      },
    });
    const { sink, resets, appends, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(resets[0]?.hasMore).toBe(true);
    await controller.loadMoreSessions();
    expect(listInputs.at(-1)).toEqual({ cursor: 'CUR1' });
    expect(appends).toEqual([{ ids: ['ses_old0'], hasMore: false }]);
    emit(streams, 'session.renamed', { sessionID: 'ses_old0', title: 'Renamed' });
    expect(events).toMatchObject([
      { type: 'session.upserted', session: { id: 'ses_old0', title: 'Renamed' } },
    ]);
  });

  it('drops a page that was in flight when the first page was read again', async () => {
    const gate = deferred<void>();
    let treeReads = 0;
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (input?.cursor !== undefined) {
          await gate.promise;
          return { data: pageOf(1, 'ses_old'), cursor: {} };
        }
        if (!isTreeRead(input)) return empty;
        treeReads += 1;
        return { data: pageOf(50, 'ses_a'), cursor: { next: 'CUR1' } };
      },
    });
    const { sink, appends } = recordingSink();
    const { controller } = withSink(api, sink);
    controller.onServerState(RUNNING);
    await controller.resync();
    const more = controller.loadMoreSessions();
    await flush();
    await controller.resync();
    gate.resolve();
    await more;
    expect(treeReads).toBe(2);
    expect(appends).toEqual([]);
  });

  it('keeps a late answer of an older search from replacing the newer one', async () => {
    const gate = deferred<void>();
    const { api } = fakeApi({
      listImpl: async (input) => {
        if (input?.search === 'old') {
          await gate.promise;
          return { data: pageOf(1, 'ses_old'), cursor: {} };
        }
        return { data: pageOf(1, 'ses_new'), cursor: {} };
      },
    });
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    const older = controller.searchSessions('old');
    const newer = await controller.searchSessions('new');
    gate.resolve();
    expect(newer?.rows.map((row) => row.id)).toEqual(['ses_new0']);
    expect(await older).toBeUndefined();
  });

  it('searches the root sessions of the folder, trimmed, on the server', async () => {
    const { api, listInputs } = fakeApi({ sessions: ['ses_a'] });
    const { controller, logs } = setup(api);
    controller.onServerState(RUNNING);
    const found = await controller.searchSessions('  taskkill ');
    expect(listInputs.at(-1)).toEqual({
      directory: SERVER.folder,
      order: 'desc',
      limit: 50,
      parentID: null,
      search: 'taskkill',
    });
    expect(found).toMatchObject({ hasMore: false });
    expect(logs.join('\n')).not.toContain('taskkill');
  });

  it('rejects a search with ServerUnavailable when no server runs', async () => {
    const { controller } = setup(fakeApi().api);
    await expect(controller.searchSessions('x')).rejects.toMatchObject({
      name: 'ServerUnavailable',
    });
  });

  /**
   * Protects the organized sessions that fall off the first page (E9-sessions-organize, Q12=1): a
   * 404 is the only proof that a session is gone (the tree prunes its organization on it), so a
   * network failure must leave the id in neither list. Provenance: a FABRICATED client whose
   * `session.get` answers by id; the real 404 shape comes from `types.d.ts` of the pinned client.
   */
  it('reads organized sessions one by one: found, missing only on a 404, nothing on a network failure', async () => {
    const { api } = fakeApi({
      getImpl: (id) => {
        if (id === 'ses_gone') return reject({ _tag: 'SessionNotFoundError', message: 'gone' });
        if (id === 'ses_down') return reject({ _tag: 'Transport', message: 'down' });
        return Promise.resolve(rowWith(id, { title: `Title of ${id}` }));
      },
    });
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    const { found, missing } = await controller.readSessions([
      'ses_a',
      'ses_gone',
      'ses_down',
      'ses_a',
    ]);
    expect(found.map((row) => row.id)).toEqual(['ses_a']);
    expect(found[0]?.title).toBe('Title of ses_a');
    expect(missing).toEqual(['ses_gone']);
  });

  it('reads organized sessions at most four at a time and at most 200 of them', async () => {
    let running = 0;
    let peak = 0;
    const { api, calls } = fakeApi({
      getImpl: async (id) => {
        running += 1;
        peak = Math.max(peak, running);
        await flush();
        running -= 1;
        return rowWith(id, {});
      },
    });
    const { controller } = setup(api);
    controller.onServerState(RUNNING);
    const ids = Array.from({ length: 250 }, (_, index) => `ses_${String(index)}`);
    const { found } = await controller.readSessions(ids);
    expect(found).toHaveLength(200);
    expect(calls.filter((call) => call === 'session.get')).toHaveLength(200);
    expect(peak).toBe(4);
  });

  it('reads nothing for organized sessions when no server runs, and mirrors the rows it found', async () => {
    const { api, calls } = fakeApi();
    const { sink, events } = recordingSink();
    const { controller, streams } = withSink(api, sink);
    expect(await controller.readSessions(['ses_a'])).toEqual({ found: [], missing: [] });
    expect(calls).not.toContain('session.get');
    controller.onServerState(RUNNING);
    const { found } = await controller.readSessions(['ses_a']);
    expect(found).toHaveLength(1);
    // Mirrored: a later rename of that row still reaches the sink.
    emit(streams, 'session.renamed', { sessionID: 'ses_a', title: 'Renamed' });
    expect(events).toMatchObject([
      { type: 'session.upserted', session: { id: 'ses_a', title: 'Renamed' } },
    ]);
  });
});

describe('renameSessionById and deleteSessionById (issue #77)', () => {
  it('renames a session without a pane, trimming the title', async () => {
    const { api, updates } = fakeApi();
    const { controller, logs, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.renameSessionById('ses_a', '  Secret plan ');
    expect(updates).toEqual([{ sessionID: 'ses_a', title: 'Secret plan' }]);
    expect(logs).toContain('info: session renamed ses_a');
    expect(logs.join('\n')).not.toContain('Secret plan');
    expect(posted.some((message) => message.type === 'request.result')).toBe(false);
  });

  it('refuses a blank or overlong title and a missing server without calling the server', async () => {
    const { api, updates } = fakeApi();
    const { controller } = setup(api);
    await expect(controller.renameSessionById('ses_a', 'x')).rejects.toMatchObject({
      name: 'ServerUnavailable',
    });
    controller.onServerState(RUNNING);
    for (const title of ['   ', 'x'.repeat(MAX_SESSION_TITLE_LENGTH + 1)]) {
      await expect(controller.renameSessionById('ses_a', title)).rejects.toMatchObject({
        name: 'InvalidTitle',
      });
    }
    expect(updates).toEqual([]);
  });

  it('heals a session that no longer exists as removed and rejects with the server error', async () => {
    const { api } = fakeApi({
      updateError: { _tag: 'SessionNotFoundError', message: 'Session not found' },
    });
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await expect(controller.renameSessionById('ses_gone', 'New')).rejects.toMatchObject({
      _tag: 'SessionNotFoundError',
    });
    expect(posted).toContainEqual({ type: 'session.removed', sessionID: 'ses_gone' });
  });

  it('deletes a session without a pane and closes it for the pane that showed it, without the "outside this view" notice', async () => {
    const { api, sessionRemoves } = fakeApi({ sessions: ['ses_open'], titles: { ses_open: 'T' } });
    const { controller, confirmations, posted, memoryWrites } = setup(api, 'ses_open');
    controller.onServerState(RUNNING);
    await controller.resync();
    expect(controller.sessionOf(controller.pane.id)).toBe('ses_open');
    await expect(controller.deleteSessionById('ses_open')).resolves.toEqual({ deleted: true });
    expect(confirmations).toEqual([{ title: 'T', running: false }]);
    expect(sessionRemoves).toEqual([{ sessionID: 'ses_open' }]);
    expect(controller.sessionOf(controller.pane.id)).toBeUndefined();
    expect(memoryWrites.at(-1)).toEqual({ folder: SERVER.folder, id: undefined });
    expect(posted.some((message) => message.type === 'notice')).toBe(false);
    expect(posted.some((message) => message.type === 'request.result')).toBe(false);
  });

  it('resolves deleted false when the user declines, and sends no DELETE', async () => {
    const { api, sessionRemoves } = fakeApi();
    const { controller } = setup(api, undefined, undefined, undefined, () =>
      Promise.resolve(false),
    );
    controller.onServerState(RUNNING);
    await expect(controller.deleteSessionById('ses_a')).resolves.toEqual({ deleted: false });
    expect(sessionRemoves).toEqual([]);
  });

  it('heals a session that is already gone as removed and rejects, asking nobody', async () => {
    const { api } = fakeApi({
      getError: { _tag: 'SessionNotFoundError', message: 'Session not found' },
    });
    const { controller, posted, confirmations } = setup(api);
    controller.onServerState(RUNNING);
    await expect(controller.deleteSessionById('ses_gone')).rejects.toMatchObject({
      _tag: 'SessionNotFoundError',
    });
    expect(confirmations).toEqual([]);
    expect(posted).toContainEqual({ type: 'session.removed', sessionID: 'ses_gone' });
  });

  it('rejects with ServerUnavailable when no server runs', async () => {
    const { controller } = setup(fakeApi().api);
    await expect(controller.deleteSessionById('ses_a')).rejects.toMatchObject({
      name: 'ServerUnavailable',
    });
  });
});

// Issue #124: autoStart off. SYNTHETIC: the server manager is replaced by `restartHook`, which
// stands for what `restart()` does to the state (the real manager publishes `restarting` before
// its first await; that is read in `serverManager.ts`, and `test:visual` step 32 runs the whole
// chain in a real VS Code). The fake client and stream are the usual ones of this file.
describe('autoStart off: not-started and the prompt that starts the server (issue #124)', () => {
  type PromptSend = Extract<WebviewToHost, { type: 'prompt.send' }>;
  const send = (requestId = 'r1'): PromptSend => ({
    type: 'prompt.send',
    requestId,
    text: 'hi',
    delivery: 'queue',
    files: [],
  });
  const STARTING: ServerState = { kind: 'restarting', reason: 'command' };
  const results = (posted: HostToWebview[]) =>
    posted.flatMap((m) => (m.type === 'request.result' ? [m] : []));

  it('shows not-started to the panes and the status sink, and the status sink hears the catalog', async () => {
    const { api } = fakeApi();
    const { controller, posted, statusCalls, streams } = setup(api);
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    expect(posted).toContainEqual({
      type: 'connection.state',
      connection: { state: 'not-started', reason: 'auto-start-off' },
    });
    expect(statusCalls.connections).toEqual(['not-started']);
    controller.onServerState(RUNNING);
    emit(streams, 'server.connected', {});
    await flush();
    await flush();
    expect(statusCalls.catalogs.at(-1)?.models.length).toBe(2);
    controller.onServerState({ kind: 'stopped' });
    expect(statusCalls.catalogs.at(-1)).toBeUndefined();
  });

  it('starts the server once for the prompt and sends it after connecting, in a new session', async () => {
    const { api, calls, prompts } = fakeApi();
    // The pane shows no session, but the first server will hand it the remembered one (P3=1).
    const { controller, posted, serverCalls, restartHook, streams } = setup(api, 'ses_old');
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    restartHook.run = () => {
      controller.onServerState(STARTING);
    };
    const first = controller.handle(send('r1'));
    const second = controller.handle(send('r2'));
    await flush();
    controller.onServerState(RUNNING);
    streams[0]?.options.onState({ kind: 'connected' });
    await Promise.all([first, second]);
    expect(serverCalls.filter((call) => call === 'restart')).toHaveLength(1);
    expect(calls).toContain('session.create');
    expect(prompts.map((p) => p.sessionID)).toEqual(['ses_new', 'ses_new']);
    expect(results(posted)).toEqual([
      { type: 'request.result', requestId: 'r1' },
      { type: 'request.result', requestId: 'r2' },
    ]);
  });

  it('answers ServerUnavailable when the start ends unavailable', async () => {
    const { api, prompts } = fakeApi();
    const { controller, posted, restartHook } = setup(api);
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    restartHook.run = () => {
      controller.onServerState(STARTING);
    };
    const done = controller.handle(send());
    await flush();
    controller.onServerState({ kind: 'unavailable', reason: 'start-failed', message: 'boom' });
    await done;
    expect(prompts).toEqual([]);
    expect(results(posted)[0]).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });

  // Issue #153. SYNTHETIC: the manager is a fake that replays the states the real one publishes
  // when the plugin confirmation is cancelled (`restarting` -> `starting` -> `not-started`).
  it('passes the project-plugins reason on and answers ServerUnavailable when the start falls back to it', async () => {
    const { api, prompts } = fakeApi();
    const { controller, posted, restartHook } = setup(api);
    const held: ServerState = { kind: 'not-started', reason: 'project-plugins' };
    controller.onServerState(held);
    expect(posted).toContainEqual({
      type: 'connection.state',
      connection: { state: 'not-started', reason: 'project-plugins' },
    });
    restartHook.run = () => {
      controller.onServerState(STARTING);
    };
    const done = controller.handle(send());
    await flush();
    controller.onServerState(held);
    await done;
    expect(prompts).toEqual([]);
    expect(results(posted)[0]).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });

  // Protects the review finding W1 (#124): without `startWaiter?.(false)` in `dispose()`, a prompt
  // waiting for the server stays pending forever once the controller is disposed. SYNTHETIC.
  it('dispose releases a prompt that waits for the server to start', async () => {
    const { api, prompts } = fakeApi();
    const { controller, restartHook } = setup(api);
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    restartHook.run = () => {
      controller.onServerState(STARTING);
    };
    let settled = false;
    const done = controller.handle(send()).then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    controller.dispose();
    await done;
    expect(settled).toBe(true);
    expect(prompts).toEqual([]);
  });

  it('answers ServerUnavailable at once when the manager refuses the restart', async () => {
    const { api } = fakeApi();
    const { controller, posted, serverCalls } = setup(api);
    controller.onServerState({ kind: 'not-started', reason: 'auto-start-off' });
    // `restartHook` does nothing: the state stays not-started, like a refused restart.
    await controller.handle(send());
    expect(serverCalls).toContain('restart');
    expect(results(posted)[0]).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });

  it('keeps the answer ServerUnavailable and starts nothing when the connection is not not-started', async () => {
    const { api } = fakeApi();
    const { controller, posted, serverCalls } = setup(api);
    controller.onServerState({ kind: 'stopped' });
    await controller.handle(send());
    expect(serverCalls).toEqual([]);
    expect(results(posted)[0]).toMatchObject({ error: { code: 'ServerUnavailable' } });
  });
});

// Issue #128 (E10, phase 1): what the controller does for the settings tab through the optional
// `deps.serverConfig` sink. Provenance: the same FAKE client as the rest of the file, so this
// proves the controller's wiring (who is attached, detached and told which events), not the
// contract with a server; the sink itself is covered by `serverConfig.test.ts`.
describe('the settings sink (issue #128)', () => {
  /** A sink that records what the controller tells it, in order. */
  function recordingSink() {
    const trail: string[] = [];
    const attached: Array<{ api: unknown; epoch: number; secrets: unknown }> = [];
    const sink: ServerConfigSink = {
      attach: (api, epoch, secrets) => {
        trail.push('attach');
        attached.push({ api, epoch, secrets });
      },
      detach: () => {
        trail.push('detach');
      },
      event: (type) => {
        trail.push(`event:${type}`);
      },
    };
    return { sink, trail, attached };
  }

  it('makes no settings read of its own and works without a sink', async () => {
    const { api, calls } = fakeApi();
    const { controller, streams } = setup(api);
    controller.onServerState(RUNNING);
    emit(streams, 'server.connected', {});
    emit(streams, 'integration.updated', {});
    await flush();
    expect(calls.filter((call) => /^(integration|mcp)\./.test(call))).toEqual([]);
  });

  it('attaches the client with the server secrets, and detaches when the server goes', () => {
    const { api } = fakeApi();
    const { sink, trail, attached } = recordingSink();
    const { controller } = setup(
      api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sink,
    );
    controller.onServerState(RUNNING);
    // `stopStream` runs at the start of every `running` too, so the first attach is preceded by a
    // detach of nothing (the sink must tolerate it).
    expect(trail).toEqual(['detach', 'attach']);
    expect(attached[0]?.api).toBe(api);
    expect(attached[0]?.secrets).toEqual({ url: SERVER.url, password: SERVER.password });
    controller.onServerState({ kind: 'stopped' });
    expect(trail).toEqual(['detach', 'attach', 'detach']);
    controller.onServerState(RUNNING);
    expect(trail).toEqual(['detach', 'attach', 'detach', 'detach', 'attach']);
    expect(attached[1]?.epoch).toBeGreaterThan(attached[0]?.epoch ?? Number.POSITIVE_INFINITY);
  });

  it('detaches the old server before attaching a new one at the same moment', () => {
    const { api } = fakeApi();
    const { sink, trail } = recordingSink();
    const { controller } = setup(
      api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sink,
    );
    controller.onServerState(RUNNING);
    controller.onServerState({ kind: 'running', server: { ...SERVER, password: 'pw-secret-2' } });
    expect(trail).toEqual(['detach', 'attach', 'detach', 'attach']);
  });

  it('hands every event to the sink first, also those the controller consumes itself', async () => {
    const { api, calls } = fakeApi();
    const { sink, trail } = recordingSink();
    const { controller, streams } = setup(
      api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sink,
    );
    controller.onServerState(RUNNING);
    emit(streams, 'server.connected', {});
    emit(streams, 'integration.updated', {});
    emit(streams, 'mcp.status.changed', { server: 'docs' });
    emit(streams, 'location.shutdown', {});
    await flush();
    expect(trail).toEqual([
      'detach',
      'attach',
      'event:server.connected',
      'event:integration.updated',
      'event:mcp.status.changed',
      'event:location.shutdown',
    ]);
    // The chat still reloads its catalog on the events it always did.
    expect(calls.filter((call) => call === 'provider.list').length).toBeGreaterThan(0);
  });
});

// Protects the translation of the notices the controller sends to the webview (E11-i18n phase 4a):
// with the shipped Spanish catalog loaded, a refused command reads in Spanish, and the catalog is
// taken out again after each test so the rest of the file keeps comparing English. Provenance: the
// same FAKE `ChatApi` as the rest of the file; the Spanish text is read from
// `l10n/bundle.l10n.es.json`, so this proves the call goes through the catalog, not that the
// translation is good.
describe('Spanish notices (E11-i18n)', () => {
  beforeEach(useSpanish);
  afterEach(useEnglish);

  it('refuses an unlisted command in Spanish with the Spanish catalog loaded', async () => {
    const { api } = fakeApi();
    const { controller, posted } = setup(api);
    controller.onServerState(RUNNING);
    await controller.handle({
      type: 'prompt.send',
      requestId: 'r1',
      text: 'x',
      command: 'nope',
      delivery: 'queue',
      files: [],
    });
    expect(posted.filter((m) => m.type === 'request.result').at(-1)).toMatchObject({
      requestId: 'r1',
      error: {
        code: 'CommandUnavailable',
        message: 'El comando /nope no está disponible en este servidor',
      },
    });
  });
});
