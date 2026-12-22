// Identifiers shared by the host code. The ids of the view container, view, commands and the
// opencodePath setting are declared twice: here and in `contributes` of package.json, and they
// MUST stay identical. CONFIG_SECTION and OPENCODE_PATH_KEY are only the prefix and suffix of
// that setting id; LOG_CHANNEL_NAME lives only here and is NOT checked by any test.
// `manifest.test.ts` (issue #4) compares against the real package.json in both directions:
// VIEW_CONTAINER_ID, CHAT_VIEW_ID and SHOW_LOGS_COMMAND_ID must exist in `contributes`, and every
// contributed command / view / view container id must have a constant here.
// `opencodeBinary.test.ts` (issue #7) checks that OPENCODE_PATH_SETTING exists in
// `contributes.configuration` with scope `machine`. A new command, view or view container
// without its constant fails `manifest.test.ts`. Since issue #38 the `contributes.configuration`
// describe of that file also fails for a contributed setting without a constant here (and for
// one without type, default, scope, description or a distinct `order`).

/** Activity Bar container id (`contributes.viewsContainers.activitybar[].id`). */
export const VIEW_CONTAINER_ID = 'openVsCode';

/** Chat webview view id (`contributes.views.openVsCode[].id`). */
export const CHAT_VIEW_ID = 'openVsCode.chat';

/**
 * Native Sessions tree view, shown in place of the chat while `openVsCode.chatLocation` is `editor`
 * (issue #77, `contributes.views.openVsCode[].id`). It lists the sessions of the folder and holds
 * no chat.
 */
export const SESSIONS_VIEW_ID = 'openVsCode.sessions';

/**
 * Quick start webview view above the Sessions tree (E9-sidebar-home, issue #187,
 * `contributes.views.openVsCode[].id`). Shown with the Sessions view, i.e. while
 * `openVsCode.chatLocation` is not `sidebar`.
 */
export const HOME_VIEW_ID = 'openVsCode.home';

/**
 * Native "Changes of the sessions" tree below the Sessions tree (E9-sidebar-home, issue #187):
 * the files the agent changed, per session, each opening VS Code's own diff. Collapsed the first
 * time it is shown.
 */
export const CHANGES_VIEW_ID = 'openVsCode.sessionChanges';

/**
 * Native "Usage (all projects)" tree (E9-sidebar-home, issue #187, decision P3=2): cost and tokens
 * of today and of the last 7 days over the WHOLE opencode database. Collapsed the first time it is
 * shown; it reads nothing from the server while collapsed or hidden.
 */
export const USAGE_VIEW_ID = 'openVsCode.usage';

/**
 * Internal command behind the `command` of every file row of the Changes view (E9-sidebar-home):
 * opens the native diff of one changed file. Arguments: the session id and the listed path.
 * Registered always and NOT contributed (it takes arguments), like {@link OPEN_SESSION_COMMAND_ID}.
 */
export const OPEN_CHANGED_FILE_COMMAND_ID = 'openVsCode.openChangedFile';

/**
 * Command id of the refresh button of the Changes view title (contributed, hidden from the palette
 * with `when: false`; E9-sidebar-home): reloads the files of the sessions already expanded.
 */
export const REFRESH_CHANGES_COMMAND_ID = 'openVsCode.refreshChanges';

/**
 * Command id of the refresh button of the Usage view title (contributed, hidden from the palette
 * with `when: false`; E9-sidebar-home): reads both periods again.
 */
export const REFRESH_USAGE_COMMAND_ID = 'openVsCode.refreshUsage';

/**
 * Test-mode command (E9-sidebar-home): answers what the Changes and Usage trees would draw
 * (`{ changes, usage }`, text only), by calling their real data providers. Registered only under
 * `ExtensionMode.Test`, never contributed; the fake-server suite reads the views through it
 * because the integration API cannot read a tree. An optional argument `{ expand: sessionID }`
 * expands that session of the Changes tree first.
 */
export const TEST_SIDEBAR_VIEWS_COMMAND_ID = 'openVsCode.test.sidebarViews';

/**
 * Test-mode command (E9-sidebar-home, Quick start): hands a raw message to the home controller as if
 * the home webview had sent it, through the SAME guard (`isHomeWebviewToHost`) and revalidation, and
 * resolves with the `home.result` it posted (or `undefined`). The test API cannot reach into a
 * webview. Registered only under `ExtensionMode.Test`, never contributed.
 */
export const TEST_HOME_MESSAGE_COMMAND_ID = 'openVsCode.test.homeMessage';

/**
 * Test-mode command: the `home.state` the controller would send now, as plain JSON. Registered only
 * under `ExtensionMode.Test`, never contributed.
 */
export const TEST_HOME_STATE_COMMAND_ID = 'openVsCode.test.homeState';

/**
 * `viewType` of the editor tabs that show the chat (issue #77). Not contributed: a
 * `WebviewPanel` needs no entry in `contributes`. VS Code may prefix the type it reports in
 * `TabInputWebview.viewType` (HYPOTHESIS), so tests compare with `endsWith`.
 */
export const CHAT_PANEL_VIEW_TYPE = 'openVsCode.chatPanel';

/**
 * Command id of "OpenCode: Open Extension Settings" (contributed; issue #77): Settings filtered to
 * this extension. Called "Open Settings" until E10-config-views (issue #128, decision P1=1), when
 * that name went to {@link OPEN_SERVER_SETTINGS_COMMAND_ID}; the id stays so welcome links and
 * keybindings keep working. It is the link at the foot of the OpenCode Settings tab.
 */
export const OPEN_SETTINGS_COMMAND_ID = 'openVsCode.openSettings';

/**
 * Command id of "OpenCode: Open Settings…" (contributed; issue #128, E10): opens the OpenCode
 * Settings tab (providers and MCP servers), or reveals it when it is already open. It is the gear
 * of the Chat and Sessions view title bars.
 */
export const OPEN_SERVER_SETTINGS_COMMAND_ID = 'openVsCode.openServerSettings';

/**
 * `viewType` of the OpenCode Settings tab (issue #128). Not contributed: a `WebviewPanel` needs no
 * entry in `contributes`. VS Code may prefix the type it reports in `TabInputWebview.viewType`
 * (HYPOTHESIS), so tests compare with `endsWith`.
 */
export const SETTINGS_PANEL_VIEW_TYPE = 'openVsCode.settingsPanel';

/**
 * Internal command behind the "Copy code" link of the sign-in notification (issue #128). Takes NO
 * argument on purpose: it copies the device code of the attempt in progress, so a crafted
 * `command:` link cannot put arbitrary text on the clipboard. Always registered, NOT contributed.
 */
export const COPY_AUTH_CODE_COMMAND_ID = 'openVsCode.internal.copyAuthCode';

/**
 * Internal command behind the "Copy link" button of the sign-in notification, shown when the link
 * is not opened because VS Code would rewrite its query. Takes NO argument, like
 * {@link COPY_AUTH_CODE_COMMAND_ID}: it copies the link of the attempt in progress. Always
 * registered, NOT contributed.
 */
export const COPY_AUTH_LINK_COMMAND_ID = 'openVsCode.internal.copyAuthLink';

/**
 * Internal command that pre-answers the NEXT dialogs of the provider sign-in (issue #128) without
 * showing them, because the integration tests cannot type into a masked `showInputBox` or click a
 * modal. Argument: `{ key?: string | null, code?: string | null, confirm?: boolean, approve?:
 * boolean }` (`null` dismisses the box; `approve: false` makes the fake/visual browser seam open
 * nothing, so an OAuth attempt stays pending). Registered ONLY in `ExtensionMode.Test`, NOT
 * contributed, like {@link TEST_SESSION_ANSWERS_COMMAND_ID}.
 */
export const TEST_PROVIDER_ANSWERS_COMMAND_ID = 'openVsCode.test.providerAnswers';

/**
 * Internal command that hands a raw message to the settings controller as if the OpenCode Settings
 * webview had sent it (issue #128), because the test API cannot reach into a webview. It goes
 * through the same guard and revalidation as a real message. Registered ONLY in
 * `ExtensionMode.Test`, NOT contributed, like {@link INJECT_WEBVIEW_MESSAGE_COMMAND_ID}.
 */
export const TEST_SETTINGS_MESSAGE_COMMAND_ID = 'openVsCode.test.settingsMessage';

/**
 * Internal command that returns the `settings.state` the controller would send now, as plain JSON
 * (issue #128). Registered ONLY in `ExtensionMode.Test`, NOT contributed.
 */
export const TEST_SETTINGS_STATE_COMMAND_ID = 'openVsCode.test.settingsState';

/** Key of the chat-location setting inside {@link CONFIG_SECTION} (issue #77): `sidebar` or `editor`. */
export const CHAT_LOCATION_KEY = 'chatLocation';

/** Full id of the chat-location setting (`contributes.configuration.properties`; also read by the `when` of the views). */
export const CHAT_LOCATION_SETTING = 'openVsCode.chatLocation';

/** Command id of "OpenCode: Show Logs" (`contributes.commands[].command`). */
export const SHOW_LOGS_COMMAND_ID = 'openVsCode.showLogs';

/**
 * Internal command that feeds a webview message to the host as if the webview had sent it
 * (issue #14). It is registered ONLY when the extension runs in `ExtensionMode.Test` and it is
 * deliberately NOT declared in `contributes`: it is not a user command. `manifest.test.ts` only
 * demands a constant for what IS contributed, so having one here for an uncontributed id is fine.
 */
export const INJECT_WEBVIEW_MESSAGE_COMMAND_ID = 'openVsCode.test.injectWebviewMessage';

/**
 * Internal command that creates a `WebviewPanel` of {@link CHAT_PANEL_VIEW_TYPE} and hands it to
 * the SAME `ChatPanels.restore` the panel serializer uses (issue #77), because the test API cannot
 * make VS Code call a serializer (a real Reload Window kills the test host). Argument:
 * `{ state?: unknown, title?: string }`, the persisted webview state and the title the revived tab
 * would carry. Registered ONLY in `ExtensionMode.Test` and NOT declared in `contributes`, like
 * {@link INJECT_WEBVIEW_MESSAGE_COMMAND_ID}.
 */
export const RESTORE_CHAT_TAB_TEST_COMMAND_ID = 'openVsCode.test.restoreChatTab';

/** Command id of "OpenCode: Restart Server" (contributed; issue #10). */
export const RESTART_SERVER_COMMAND_ID = 'openVsCode.restartServer';

/** Command id of "OpenCode: Select Workspace Folder" (contributed; multi-root, issue #10). */
export const SELECT_FOLDER_COMMAND_ID = 'openVsCode.selectFolder';

/** Command id of "OpenCode: Manage Saved Permissions" (contributed; issue #18). */
export const MANAGE_PERMISSIONS_COMMAND_ID = 'openVsCode.managePermissions';

/**
 * Internal command behind the "Open chat" link of an attention notification (issue #19): shows
 * the chat view and focuses the request. Registered always, deliberately NOT declared in
 * `contributes` (it takes arguments and is no user command), like the injection command above.
 * `manifest.test.ts` only demands constants for what IS contributed.
 */
export const SHOW_REQUEST_COMMAND_ID = 'openVsCode.internal.showRequest';

/**
 * Internal command behind the "Allow once" / "Reject" links of a permission notification (issue
 * #19). Same status as {@link SHOW_REQUEST_COMMAND_ID}: registered, not contributed. Its arguments
 * come from a link in a notification, so the handler validates them before using them.
 */
export const REPLY_PERMISSION_COMMAND_ID = 'openVsCode.internal.replyPermission';

/**
 * Command id of "Add to OpenCode Chat" (contributed in `menus.explorer/context`; issue #30,
 * decision Q1 of Sergio): attaches the selected Explorer files to the prompt. It works in every
 * VS Code version, unlike dropping, which the stable 1.140+ does not deliver (#339036).
 */
export const ADD_TO_CHAT_COMMAND_ID = 'openVsCode.addToChat';

/**
 * Command id of "Add to OpenCode Chat" in the EDITOR context menu (contributed in
 * `menus.editor/context`; issue #36, decision T2=1 of Sergio): attaches the selection, or the
 * whole file, of the right-clicked document. A separate id from {@link ADD_TO_CHAT_COMMAND_ID},
 * which takes the Explorer's arguments.
 */
export const ADD_SELECTION_TO_CHAT_COMMAND_ID = 'openVsCode.addSelectionToChat';

/**
 * Command id of "Explain with OpenCode" in the EDITOR context menu and the palette (contributed;
 * issue #36): asks the chat to explain the selection, or the whole file.
 */
export const EXPLAIN_SELECTION_COMMAND_ID = 'openVsCode.explainSelection';

/**
 * Command id of "Fix with OpenCode" in the EDITOR context menu and the palette (contributed;
 * issue #36): asks the chat to fix the selection, or the whole file, with the problems VS Code
 * reports for it.
 */
export const FIX_SELECTION_COMMAND_ID = 'openVsCode.fixSelection';

/**
 * Command id of "Explain with OpenCode" in the EXPLORER context menu (contributed, hidden from
 * the palette because it needs the Explorer's arguments; issue #36, decision P2b=1 of Sergio).
 */
export const EXPLAIN_FILES_COMMAND_ID = 'openVsCode.explainFiles';

/**
 * Internal command behind the `command` of every row of the native Sessions tree (issue #77, E3):
 * opens (or reveals) the chat tab of a session. Argument: the session id. Registered always and
 * deliberately NOT contributed (it takes an argument and is no palette command), like
 * {@link SHOW_REQUEST_COMMAND_ID}; it does nothing in `sidebar` mode, where the tree is not shown.
 */
export const OPEN_SESSION_COMMAND_ID = 'openVsCode.openSession';

/**
 * Command id of "OpenCode: Rename Session…" (contributed in `view/item/context`, hidden from the
 * palette; issue #77, E3). Argument: the row clicked; without one (F2) the selected row.
 */
export const RENAME_SESSION_COMMAND_ID = 'openVsCode.renameSession';

/** Command id of "OpenCode: Delete Session" (contributed like {@link RENAME_SESSION_COMMAND_ID}). */
export const DELETE_SESSION_COMMAND_ID = 'openVsCode.deleteSession';

/**
 * Command id of "OpenCode: Search Sessions…" (contributed; issue #77, E3): the QuickPick that
 * searches session titles on the server. In the palette only in `editor` mode.
 */
export const SEARCH_SESSIONS_COMMAND_ID = 'openVsCode.searchSessions';

/**
 * Internal command of the "Show more sessions" row of the tree (issue #77, E3). Registered and NOT
 * contributed, like {@link OPEN_SESSION_COMMAND_ID}.
 */
export const SHOW_MORE_SESSIONS_COMMAND_ID = 'openVsCode.showMoreSessions';

/**
 * Context key `offline | ready | noFolder` (issue #77, E3) that picks which `viewsWelcome` entry of
 * the Sessions view shows. Set with `setContext`, read by the `when` clauses in package.json.
 */
export const SESSIONS_STATE_CONTEXT_KEY = 'openVsCode.sessionsState';

/**
 * Context key that is `true` while a title-bar filter of the Sessions view is on
 * (E9-sessions-organize): the `when` of the Clear Filters button. Set with `setContext`.
 */
export const SESSIONS_FILTERED_CONTEXT_KEY = 'openVsCode.sessionsFiltered';

/**
 * `workspaceState` key of the organization of the sessions (folders, pins, archive), one entry per
 * served folder: `{ [folderPath]: SessionOrganization }` (E9-sessions-organize, decision Q1=1). Not
 * contributed; `workspaceState` hangs from the `workspaceStorage` of VS Code, so it is lost if the
 * project folder moves (accepted, Q2=a; README "Known limitations").
 */
export const SESSION_ORGANIZATION_KEY = 'openVsCode.sessionOrganizationByFolder';

/** Command id of "OpenCode: New Folder…" (contributed, E9-sessions-organize): a top-level folder. */
export const NEW_FOLDER_COMMAND_ID = 'openVsCode.newFolder';

/** Command id of "OpenCode: New Subfolder…" (contributed, row menu of a folder; needs a folder). */
export const NEW_SUBFOLDER_COMMAND_ID = 'openVsCode.newSubfolder';

/** Command id of "OpenCode: Rename Folder…" (contributed, row menu of a folder). */
export const RENAME_FOLDER_COMMAND_ID = 'openVsCode.renameFolder';

/** Command id of "OpenCode: Delete Folder" (contributed, row menu of a folder; deletes no session). */
export const DELETE_FOLDER_COMMAND_ID = 'openVsCode.deleteFolder';

/** Command id of "OpenCode: Move to Folder…" (contributed, row menu of a session). */
export const MOVE_TO_FOLDER_COMMAND_ID = 'openVsCode.moveToFolder';

/** Command id of "OpenCode: Pin" (contributed, row menu of a session). */
export const PIN_SESSION_COMMAND_ID = 'openVsCode.pinSession';

/** Command id of "OpenCode: Unpin" (contributed, row menu of a pinned session). */
export const UNPIN_SESSION_COMMAND_ID = 'openVsCode.unpinSession';

/** Command id of "OpenCode: Archive" (contributed, row menu of a session). */
export const ARCHIVE_SESSION_COMMAND_ID = 'openVsCode.archiveSession';

/** Command id of "OpenCode: Unarchive" (contributed, row menu of an archived session). */
export const UNARCHIVE_SESSION_COMMAND_ID = 'openVsCode.unarchiveSession';

/** Command id of "OpenCode: Filter Sessions…" (contributed): the multiple-choice filter picker. */
export const FILTER_SESSIONS_COMMAND_ID = 'openVsCode.filterSessions';

/** Command id of "OpenCode: Clear Filters" (contributed): shown while a filter is on. */
export const CLEAR_FILTERS_COMMAND_ID = 'openVsCode.clearFilters';

/**
 * Internal command that answers the NEXT dialogs of the Sessions tree without showing them (issue
 * #77, E3; E9-sessions-organize), because the integration tests cannot type into a `showInputBox`,
 * pick from a QuickPick or click a modal. Argument: `{ title?: string | null, confirmDelete?:
 * boolean, folderName?: string | null, pickFolder?: null | 'none' | 'new' | string[],
 * confirmFolderDelete?: boolean, filters?: string[] | null }` (`null` cancels; `pickFolder` is the
 * path of the folder to pick, `'none'` for "No Folder", `'new'` for "New Folder…"). Registered
 * ONLY in `ExtensionMode.Test`, NOT contributed, like {@link TEST_SET_SERVER_PASSWORD_COMMAND_ID}.
 */
export const TEST_SESSION_ANSWERS_COMMAND_ID = 'openVsCode.test.sessionAnswers';

/**
 * Internal command that returns the organization held for the served folder as plain JSON (what
 * `workspaceState` has after the write queue drained), so the integration tests read the real
 * Memento. Registered ONLY in `ExtensionMode.Test`, NOT contributed.
 */
export const TEST_SESSION_ORGANIZATION_COMMAND_ID = 'openVsCode.test.sessionOrganization';

/**
 * VS Code's own chat section, read and never contributed by us (issue #236): its keys give the
 * font sizes of our chat.
 */
export const CHAT_SECTION = 'chat';
/** Full id of VS Code's chat font size setting. */
export const CHAT_FONT_SIZE_SETTING = `${CHAT_SECTION}.fontSize`;
/** Full id of VS Code's chat code block font size setting. */
export const CHAT_CODE_FONT_SIZE_SETTING = `${CHAT_SECTION}.editor.fontSize`;

/** Configuration section (the prefix of every setting id). */
export const CONFIG_SECTION = 'openVsCode';

/** Key of the opencode executable path inside {@link CONFIG_SECTION}. */
export const OPENCODE_PATH_KEY = 'opencodePath';

/** Full id of the opencode path setting (`contributes.configuration.properties`). */
export const OPENCODE_PATH_SETTING = `${CONFIG_SECTION}.${OPENCODE_PATH_KEY}`;

/** Key of the default-model setting (`provider/model`) inside {@link CONFIG_SECTION} (issue #23). */
export const DEFAULT_MODEL_KEY = 'defaultModel';

/** Full id of the default-model setting (`contributes.configuration.properties`). */
export const DEFAULT_MODEL_SETTING = `${CONFIG_SECTION}.${DEFAULT_MODEL_KEY}`;

/** Key of the external-server URL setting inside {@link CONFIG_SECTION} (issue #11). */
export const SERVER_URL_KEY = 'serverUrl';

/**
 * Full id of the external-server URL setting (`contributes.configuration.properties`). Empty
 * means "launch my own server"; a loopback address means "connect to that one".
 */
export const SERVER_URL_SETTING = `${CONFIG_SECTION}.${SERVER_URL_KEY}`;

/** Key of the auto-start setting inside {@link CONFIG_SECTION} (issue #124). */
export const AUTO_START_KEY = 'autoStart';

/**
 * Full id of the auto-start setting (`contributes.configuration.properties`). `false` keeps the
 * window from launching its own server until the user or the first prompt asks for it.
 */
export const AUTO_START_SETTING = `${CONFIG_SECTION}.${AUTO_START_KEY}`;

/** Key of the mods switch inside {@link CONFIG_SECTION} (E10-mods). */
export const MODS_ENABLED_KEY = 'mods.enabled';

/**
 * Full id of the setting that turns mods on or off (`contributes.configuration.properties`,
 * scope `machine`: a `.vscode/settings.json` of a cloned repository must not be able to switch on
 * code that runs with the user's permissions).
 */
export const MODS_ENABLED_SETTING = `${CONFIG_SECTION}.${MODS_ENABLED_KEY}`;

/** Command id of "OpenCode: Manage Mods…" (contributed; E10-mods): lists the mods and their state. */
export const MANAGE_MODS_COMMAND_ID = 'openVsCode.manageMods';

/** Command id of "OpenCode: Reload Mods" (contributed; E10-mods): stops every mod and discovers again; a mod switched off for this workspace stays off (E10-mod-toggles). */
export const RELOAD_MODS_COMMAND_ID = 'openVsCode.reloadMods';

/** Command id of "OpenCode: Open Mods Folder" (contributed; E10-mods): creates the root if needed and reveals it. */
export const OPEN_MODS_FOLDER_COMMAND_ID = 'openVsCode.openModsFolder';

/** Command id of "OpenCode: Run Mod Command…" (contributed; E10-mods): QuickPick of the commands of the mods. */
export const RUN_MOD_COMMAND_ID = 'openVsCode.runModCommand';

/**
 * Internal command that returns the mods state (`{ root, mods, commands, problems }`) so the
 * integration tests can read it. Registered ONLY in `ExtensionMode.Test`, NOT contributed, like
 * {@link TEST_SETTINGS_STATE_COMMAND_ID}.
 */
export const TEST_MODS_STATE_COMMAND_ID = 'openVsCode.test.modsState';

/**
 * Internal command that switches ONE mod, `(modId, enabled)`, through the same path as the popover
 * (E10-mod-toggles). Registered ONLY in `ExtensionMode.Test`, NOT contributed, like
 * {@link TEST_MODS_STATE_COMMAND_ID}; `test:visual` does not use it (it clicks the real switch).
 */
export const TEST_MOD_TOGGLE_COMMAND_ID = 'openVsCode.test.modToggle';

/**
 * Name of the output channel that shows what mods log (E10-mods). The lifecycle lines of a mod
 * (`mod x loaded`, `mod x failed: …`) go to the main {@link LOG_CHANNEL_NAME} channel, the tests'
 * source of truth.
 */
export const MODS_LOG_CHANNEL_NAME = 'OpenCode Mods';

/** Command id of "OpenCode: Forget Plugin Decision for This Folder" (contributed; issue #153). */
export const FORGET_PLUGIN_DECISION_COMMAND_ID = 'openVsCode.forgetPluginDecision';

/**
 * `globalState` key of the plugin decisions (issue #153): `{ [folderKey]: { decision, fingerprint,
 * at } }`. Machine-local and never synced: the keys are paths of this machine.
 */
export const PROJECT_PLUGIN_DECISIONS_KEY = 'openVsCode.projectPluginDecisions';

/** Id of the server status item of the status bar (issue #124). */
export const SERVER_STATUS_ITEM_ID = 'openVsCode.serverStatus';

/** Command id of "OpenCode: Set Server Password" (contributed; issue #11). */
export const SET_SERVER_PASSWORD_COMMAND_ID = 'openVsCode.setServerPassword';

/** Command id of "OpenCode: Forget Server Password" (contributed; issue #11). */
export const CLEAR_SERVER_PASSWORD_COMMAND_ID = 'openVsCode.clearServerPassword';

/**
 * Internal command that stores a server password without the input box (issue #11). Registered
 * ONLY when the extension runs in `ExtensionMode.Test` and deliberately NOT declared in
 * `contributes`, like {@link INJECT_WEBVIEW_MESSAGE_COMMAND_ID}: the integration tests cannot
 * type into a `showInputBox`.
 */
export const TEST_SET_SERVER_PASSWORD_COMMAND_ID = 'openVsCode.test.setServerPassword';

/**
 * URI scheme of the read-only documents that hold the ORIGINAL side of a "Changed files" diff
 * (issue #31). Registered by `registerSessionDiffProvider` in `sessionDiffEditor.ts`. Not a
 * contributed id, so `manifest.test.ts` neither demands nor checks it.
 */
export const SESSION_DIFF_SCHEME = 'openvscode-diff';

/**
 * Page "Install guide" of the setup guide opens (E2, issue #85, decision P4): the npm page of the
 * v2 CLI package, which names the pinned `@opencode/cli`. External, so it can change; HYPOTHESIS
 * that the page stays at that address (check by opening it).
 */
export const INSTALL_GUIDE_URL = 'https://www.npmjs.com/package/@opencode/cli';

/** Display name of the log output channel. */
export const LOG_CHANNEL_NAME = 'OpenCode';

/** Command id of "OpenCode: Open Chat" (contributed; issue #35): shows the chat, caret in the prompt. */
export const OPEN_CHAT_COMMAND_ID = 'openVsCode.openChat';

/**
 * Command id of "OpenCode: Focus Prompt" (contributed; issue #35): like Open Chat, but pressed
 * again with the chat focused it gives the focus back to the editor (a toggle).
 */
export const FOCUS_PROMPT_COMMAND_ID = 'openVsCode.focusPrompt';

/** Command id of "OpenCode: New Session" (contributed; issue #35): runs the chat's "New session" button. */
export const NEW_SESSION_COMMAND_ID = 'openVsCode.newSession';

/** Command id of "OpenCode: Stop Response" (contributed; issue #35): runs the chat's "Stop" button. */
export const STOP_RESPONSE_COMMAND_ID = 'openVsCode.stopResponse';

/**
 * Command id of "OpenCode: Toggle Work Mode" (contributed; E3-work-mode): flips the chat's session
 * between Manual and Auto. It has no default key (decision of Sergio, 07/11/2026); the user can
 * bind one.
 */
export const TOGGLE_WORK_MODE_COMMAND_ID = 'openVsCode.toggleWorkMode';

/**
 * Context key that is `true` while the chat webview has the keyboard focus (issue #35). Not a
 * contributed id: it is set with `setContext` and read by the `when` clauses of the keybindings
 * in package.json, where it is written out by hand.
 */
export const CHAT_FOCUSED_CONTEXT_KEY = 'openVsCode.chatFocused';
