# Visual tests (`npm run test:visual`)

Drives a **real VS Code** with the extension loaded and checks what no unit or integration test
can see: how the chat looks in the four themes, the notification and the badge with the view
hidden, focus on request cards, Stop, and that Restart Server and Reload Window keep the session.
It also takes screenshots. Born from a manual CDP run on 20/10/2026 that found two real bugs
(code unreadable in High Contrast Light, Stop painted as a red error).

**It needs no model, no quota and no network.** The opencode behind the extension is the
synthetic one, `src/extension/test-fixtures/fake-opencode.mjs`, which the extension launches as its
own server (see "How the extension runs the fixture"). So what the run proves is the extension's
own behaviour: the UI, the host, the protocol between them, themes, focus, CSP. It does **not**
prove that a real model chooses a tool, writes a given Markdown or follows an instruction, nor that a
real opencode sends the same events as the fixture: the shapes of a real turn are compared with the
fixture's by the opt-in `npm run test:event-shapes`, which does need a model.

## Run

```sh
npm run test:visual
```

- The script builds the host and the webview first (development bundles), then launches VS Code.
  It only needs the `stable` VS Code that `@vscode/test-electron` caches in `.vscode-test/`
  (downloaded the first time).
- It runs in CI on Windows only, on every pull request to `main`
  (`.github/workflows/visual.yml`, see "Shards and CI"); it does not run on Linux or macOS. Until
  10/11/2026 it was local-only (decision of Sergio, 22/10/2026) and the reasons for staying on
  Windows still hold: Linux needs `xvfb` and the focus under it is unverified, macOS needs `Cmd+B`
  where step 22 sends `Control+b` (step 5 clicks the layout button, and sends it only when the
  notification has no "Open" link), and contrast and screenshots vary per system.
- **Latest full run:** the full run of tooling/visual-ci-parallel on its final tree (10/11/2026,
  Windows 11, DPR 1.25): 1004.7 s, "all visual checks passed", 1 expired `waitFor` (step 34, cap
  8000 ms, 8138 ms; the checks after it passed). The run before it on the same tree STOPPED after
  step 29 because another window took the system focus. Slower than the 570 s below because the
  suite has since grown (steps up to 31 then, 53 steps now, per `--list`).
- **Duration.** A clean full run takes about 570 s counted from the moment VS Code starts
  (Windows 11, VS Code 1.144.0, 30/10/2026, steps up to 31: 1382 ok, 0 FAIL, `total 569.0 s since
  VS Code was started`; wall clock 582 s, so the build, the launch and the close add about 13 s).
  Source: the `== timings` table of that run (a local file under `.vscode-test/`, overwritten by
  later runs: the figures stay here, the path does not last). The
  slowest steps in it: 29 82.2 s, 27 47.9 s, 30 45.3 s, 24 39.5 s, 28 38.4 s, 26 30.2 s. Steps 24
  to 31 are 317.6 s of the 569.0 s (the sum of their lines in that table). For comparison, before
  step 27 existed a full run was 230-245 s on VS Code 1.143.1 (28/10/2026). The `total … since VS
  Code was started` line leaves out the build of the host and the webview and the start-up of VS
  Code. Every step prints its own `time N.N s` and the summary ends with a `== timings` table, so a
  slow step shows. After it comes `== waits` (expired `waitFor`s, the 2 s floor of `waitIdle`, fixed
  sleeps and the longest gaps between checks); none of its lines starts with `ok`, `FAIL` or `warn`,
  and each run also writes its records to `.vscode-test/visual/trace-full-<stamp>.tsv`
  (`trace-partial-<stamp>.tsv` for a filtered run).
- **Cost of verifying one area, measured on the final tree of the test:visual speed-up (31/10/2026).** Each part is timed with
  the wall clock; the webview and host examples are the ones the plan asked for, and the
  transversal row is an estimate, not a measured run:

  | Case (Windows 11, VS Code 1.144.0) | `npm test` | `test:visual` | `test:integration` | Total |
  |---|---|---|---|---|
  | Webview: `webview-ui/src/selectors/**`, group `selectors` | 33 s | 49 s (`--group selectors`) | 117 s (`--label fake-server`, 44 passing) | 199 s (3.3 min) |
  | Host: `src/extension/chatTabs.ts`, group `tabs` | 32 s | 234 s (`--group tabs`) | 170 s (`main` 43, `fake-server` 44, `default-location` 5; three builds) | 436 s (7.3 min) |
  | Transversal (`src/shared/**`, the store, `chatController.ts`): full run and the whole integration suite | 32 s | 559 s (full run) | about 197 s (not measured on the close) | about 13 min (ESTIMATE: the sum of the parts) |

  The webview run had one Vitest failure (`opencodeServer.test.ts`, `EBUSY` on a temp folder, the
  intermittent of [#90](https://github.com/sergwei/open-vs-code/issues/90)); it passed 2 of 2 on the
  rerun, and `src/` had not changed. The 10 minutes of the criterion hold per area: a file the map
  sends to the full run costs the table's transversal row, not the area's.

- **Where the time goes, and what is not worth chasing.** Measured in that same run (`== waits`):
  only 9 `waitFor`s expired, 14.3 s in all; the 2 s floor of `waitIdle` was paid 18 times (36.2 s);
  fixed sleeps add up to 111.0 s; many of them are negative windows (checking that something does
  NOT happen), which cannot be shortened without weakening the check. What can be recovered without losing a
  check is small (about 8-12 s, 2 %; Sergio closed the speed work there on 31/10/2026). So the lever
  is not a faster full run but **running it fewer times**: see "What to run when".
- **What was measured, and on which code.** The final full run (31/10/2026, the tree of the close of the test:visual speed-up:
  1382 ok, 6 warn, 0 FAIL, total 545.5 s, wall clock 559 s) ended "all visual checks passed", and
  `compare-runs` against the base below found "no differences". The base is the full run of
  30/10/2026 (with steps up to 31 and D0 in step 25, total 569.0 s), which ended "all visual checks
  passed", and so did the ones before it with step 27. The two before them, without step 27 (230.6 s and 231.4 s,
  28/10/2026), ended "all visual checks passed", and `compare-runs` against the baseline found "no
  differences". They are the first runs with VS Code's own Chat (Copilot) turned off in the test
  profile (`chat.disableAIFeatures`, the secondary side bar hidden). Earlier the same day, runs
  on earlier code failed now and then: one FAIL in step 22, and two cascades of failures (see
  below).
- **Three known intermittent failures**, not explained yet:
  - Step 36, check F2 (and F1 in principle) "the card has the focus with the document focused"
    sometimes ends with `undefined; {"hasFocus":true,"active":"BODY",…}`:
    [#151](https://github.com/sergwei/open-vs-code/issues/151). Since that issue the run prints
    `  focus trace F1:` / `  focus trace F2:` (also when green) with what the webview did with the
    focus request, and the check JSON carries `parked`; the patterns S1-S4 to read it are in the
    comment of `test/visual/run.mjs` next to `focusTraceMark`. Since #151 the webview also polls
    `hasFocus` from every arm of the request (every 100 ms for 10 s). The full run of 03/11/2026
    passed, but one run is not proof that this is solved: if F2 fails again, the `focus trace F2:`
    line says which of S1-S4 it was, and a new issue should be opened with that line.
  - Step 22 fails some checks that move the focus with `Control+Alt` (for example "Control+Alt+P
    again brings the focus back to the prompt box after the chip panel"): [#92](https://github.com/sergwei/open-vs-code/issues/92), [#100](https://github.com/sergwei/open-vs-code/issues/100). The cause is a
    HYPOTHESIS: a key sent while the focus is still moving between the webview and the editor is
    lost. It was not reproduced (18 of 18 runs of the step alone passed). Since #127 the four
    checks of `Control+Alt+P` towards the prompt box prove the caret with the real keyboard (the
    box is the active element of the chat and the chat iframe of the workbench, then a typed `q`
    must land), and when it does not arrive the run prints `caret not in the prompt box: …` with
    what each side held. Step 32 (N5) uses the same helper.
  - The webview stops answering and the failures cascade (the side bar stuck at an unintended
    width, the theme not applied, 20 s timeouts): [#93](https://github.com/sergwei/open-vs-code/issues/93).
- **The run stops itself when it cannot go on (#127).** After a step that FAILED, the run looks for
  a reason and, if it finds one, prints on its own line (not indented, not a check)
  `STOPPED after step <id>: <reason>; the remaining steps are skipped`, skips the rest, repeats it
  in `== summary` as `stopped early: …` and exits `1`. The reasons, in this order: the chat webview
  stopped answering CDP (stuck, or its socket closed) and, reopening it, a target appears but does
  not answer (if the reopen works the run goes on and prints `  reopened the chat webview after
  step <id>: <why>`, not a check; if NO target appears, because a failed step left the chat hidden
  and VS Code destroyed the webview, it prints `  no chat webview target after step <id>: <why>;
  the next step reopens it` and goes on, decision of Sergio, #1638; a later step that FAILS
  retries that reopen while the connection stays missing, and prints the line again if there is
  still no target: NOT observed, and the passing steps pay none of the 15 s); the VS Code window
  does not have the system focus (`document.hasFocus()` false for 3 s: another window is in front); a modal
  dialog of VS Code is open (its text, cut to 80 characters, goes in the line: the GitHub/Copilot
  terms dialog of `--with-copilot` shows up here). It only looks after a step that failed or left
  the chat connection stuck (a CDP call timed out): a run with neither is never cut. A stuck
  connection that reopens fine does not fail the run, it only prints the `reopened` line.
  The line `system focus true|false` next to the `window …` line is data, not a check.
  Focus loss diagnosis (tooling/vscode-1146): when the focus is lost (after a failed step, or found
  missing when a step starts) the run prints a line in column 0, not a check: `system focus lost
  after|before step <id>: foreground <process> pid <pid> "<title>" (<class>); regained via
  bringToFront|SetForegroundWindow|not regained in <N.N> s`, and tries to take the focus back
  (`Page.bringToFront`, then `SetForegroundWindow` on the VS Code process); the seconds are the
  cost of that handling, which `== timings` does not count. Found when a step starts, the run
  always goes on. After a failed step, if the focus comes back the run goes on (the failed step stays FAIL); if not,
  `STOPPED` names the window in front. Only with `GITHUB_ACTIONS=true` it also saves
  `FAIL-desktop-<when>.png` (whole desktop; uploaded with the `visual-evidence-*` artifact).
  If the window in front is the VS Code under test itself (its pid, or this run's exact workspace
  folder name in the title) it prints only `system focus false before|after step <id>: VS Code
  itself in front` and tries no recovery; after a failed step the cut is as before, with no
  window named. CI run 43077896965 had printed e.g. `system focus lost before step 28: foreground
  Code pid 3780 "[Extension Development Host] open-vs-code-visual-JCfsun ..."; not regained in 6.8
  s` in 11 steps (~65 s), all of which passed: shard 2 pid 3780 (steps 28, 29, 31, 32), shard 3
  pid 8840 (36, 38), shard 4 pid 4948 (47, 48, 49, 52, 53). HYPOTHESIS on the cause: the window was
  ours but not active in the runner's session; "focus inside a webview" is not shown, and neither
  is that those pids are children of the one we spawned (compare with each shard's `VS Code pid`
  line).
  Seen on Windows 11, VS Code 1.146.0 (11/11/2026, before the seconds were added to the line): a window of our own with TopMost did not take the foreground;
  with the probe forced to false once at the start of step 2 the run printed `system focus lost
  before step 2: foreground Code pid <pid> ...; regained via bringToFront` and step 2 ran. Not
  seen: a recovery with another process in front, the after-a-failed-step path, `SetForegroundWindow`
  and the desktop capture; UNVERIFIED until a CI run loses the focus.
  VERIFIED on Windows 11, VS Code 1.144.0 (01/11/2026) by temporary mutations at the end of step 1,
  `--steps 1,2`, all reverted: `Help: About` left open plus a failed check printed `STOPPED after
  step 1: a modal dialog of VS Code is open ("Copy OK Visual Studio Code Version: 1.144.0 Commit:
  2c33b50b16c472efe58357d1d2a8"); the remaining steps are skipped` (text read by `innerText`); a
  closed socket plus a failed check, with a reopen whose target never answers, printed `STOPPED
  after step 1: the chat webview stopped answering CDP (the webview CDP socket is closed; reopening
  it failed: the chat webview stopped answering CDP (CDP Runtime.enable timed out after 20000
  ms))`, exit 1, step 2 did not run; with a reopen that finds no target it printed `no chat webview
  target after step 1: the webview CDP socket is closed; the next step reopens it` and step 2 ran;
  with a reopen that works, `reopened the chat webview after step 1: the webview CDP socket is
  closed` and step 2 ran; a `Runtime.evaluate` that never answers (stuck, no failed check) printed
  `reopened the chat webview after step 1: CDP Runtime.evaluate timed out after 20000 ms` and the run
  ended with exit 0. The focus cause was verified on 31/10/2026 (a probe forced to false printed
  `STOPPED … does not have the system focus`) before the reopen change and not re-run after it.
  OBSERVED once, in a real run (01/11/2026): the full `--with-copilot` run was cut at step 27 by this
  cause, with the literal line `STOPPED after step 27: the VS Code window does not have the system
  focus (another window is in front); the remaining steps are skipped`. It came in step 27, the
  same one it cut, after `FAIL C7` (see `--with-copilot` below), while Sergio was using the
  machine. The line is observed; that another window was really in front is HYPOTHESIS, not
  confirmed. The earlier spike stands as it was: a Notepad and a topmost form opened by the
  spike did not take the foreground from the session of the agent, `hasFocus()` stayed true.
  NOT observed: a really frozen webview, the `workbench` cause (a probe that times out).
- Needs Node 22+ (global `WebSocket`) and a display (a real window opens; on Linux use `xvfb-run`).
- Exit code `0` when every assertion held, `1` when any failed, `2` when it could not start (the
  build is missing, or the VS Code download, launch or CDP connection failed).
- Save the output with `npm run test:visual > .vscode-test/visual/run-output.txt 2>&1` to reread it.

### Running only some steps

```sh
node test/visual/run.mjs --steps 11,14,23     # no build: dist/ must be up to date
npm run test:visual -- --steps 11,14,23       # builds first
```

- `--steps a,b,c` runs those steps, always in the canonical order of the table below (a filter
  never reorders). An unknown id exits with `2` and lists the valid ones.
- **The prerequisites are added automatically and announced**: `--steps 8` runs 1, 5, 6, 6b and 8,
  and prints `steps added because the requested ones need them: 1, 5, 6, 6b (requested: 8)`. They
  are whole steps, so they bring their own `ok` lines; there is no separate set-up code that the
  full run never exercises. The dependencies live in `STEPS[].needs` in `steps.mjs`.
- A filtered run starts with the banner `PARTIAL RUN (steps …): not evidence for a commit` and writes
  its screenshots to `.vscode-test/visual/shots-partial/` and the README crops to
  `.vscode-test/visual/readme-partial/`, so the `shots/` and `readme/` of the last full run are not
  touched. Without the step 0 VS Code starts normally (the fixture, no `.down` marker).
- The check that the fixture kept its state file only runs if a selected step sends a prompt. A
  selection without the step 20 should not touch the clipboard: read in `run.mjs`, only that step
  uses `withSavedClipboard` and none presses Copy or Ctrl+C (not observed by running).
- `--bail` is for development: the run stops after the first step that fails and skips the rest,
  instead of letting every later wait expire on a broken state. It exits with `1`, prints its own
  banner, and is **not evidence**: a run without it reports every failure.
- `--with-copilot` (issue #98) starts VS Code without the two settings that hide the Chat
  (Copilot) and turn the AI features off (`workbench.secondarySideBar.defaultVisibility`,
  `chat.disableAIFeatures`), and prints `copilot: secondary side bar visible <bool>`. Use it before
  a release, to see the extension in a profile closer to a user's. Like `--bail` it prints its own
  banner, writes to `shots-partial/` and `readme-partial/` and is **not evidence**:
  `fingerprint.mjs --check` exits `3` on it. Observed on Windows 11, VS Code 1.144.0, in one full
  run of 01/11/2026:
  - steps 0-26 with no FAIL;
  - `copilot: secondary side bar visible false`: the side bar did not show, so the Chat panel was
    not seen (with `--steps 1` the side bar was NOT visible either, 31/10/2026);
  - `FAIL C7 Insert at cursor from the tab wrote into src/sample.ts, the last text editor (first line
    "")` at step 27, just before the focus stop above, while Sergio was using the machine; its cause
    is not known, and it may be the same loss of focus (HYPOTHESIS);
  - the run stopped at step 27 by the focus cause, and `fingerprint.mjs --check` exited `3` ("not
    evidence");
  - a GitHub/Copilot modal was never seen with this flag, so nothing says that one stops the run.
  Why the side bar does not show is HYPOTHESIS: the test profile may not load Copilot Chat at all.
  UNVERIFIED: whether the extension is loaded in that profile.
- `--all-themes` takes the screenshots that are only screenshots (11g, 12b, 12d, 12f, 14b, 14d) in
  the four themes. By default they are taken once, in dark. It never changes a check, so it never
  changes the `ok` lines; use it when a task touches the CSS of those views.
- **Only the full run (no `--steps`, no `--group`, no `--affected`, no `--bail`, no `--with-copilot`) is evidence for a
  commit.** A filtered run answers "does my change to step N still hold" in seconds; it does not
  prove that the other steps do.

### Groups, `--affected` and `--list`

```sh
node test/visual/run.mjs --list --group tabs        # prints the resolved selection, runs nothing
npm run test:visual -- --group selectors --bail     # builds first
npm run test:visual -- --affected --bail            # the groups of the files you changed
npm run test:visual -- --affected main              # changes since the merge-base with `main`
```

- **`--group a,b`** runs every step of those groups, joined with `--steps` if both are given, and
  closes over `needs` like `--steps` does. An unknown group exits with `2` and lists the valid ones.
  The groups are the `groups` of each step in `steps.mjs` (a step can be in several). Step time is
  the `time` of the step in the full run of 30/10/2026 (its `== timings` table; the saved file is
  local and gets overwritten); "with prerequisites" adds the steps `needs` pulls in (1, 2, 5, 6, 6b), and neither
  counts the build and the start-up of VS Code (about 13 s in that run):

  | Group | Steps | Steps alone (s) | With prerequisites (s) |
  |---|---|---|---|
  | `smoke` | 1, 2, 5, 8 | 15.9 | 23.0 |
  | `setup` | 0, 7, 7b, 21, 25 | 55.6 | 68.3 |
  | `render` | 2, 3, 4, 15, 17, 18, 19 | 67.7 | 67.8 |
  | `requests` | 5, 6, 6b, 8, 30 | 58.2 | 58.3 |
  | `sessions` | 9, 10, 29, 34 | 177.7 (1/11/2026, `--group sessions`) | 186.2 (1/11/2026; adds 1 and 2) |
  | `config` | 35, 36 | 55.7 (1/11/2026, `--group config`, steps 35 and 36 only) | 59.3 (adds 1; start-up of VS Code not counted) |
  | `selectors` | 11, 14, 23 | 33.4 | 33.5 |
  | `composer` | 13, 16, 20, 24, 26 | 115.1 | 125.2 |
  | `keyboard` | 22 | 15.9 | 26.0 |
  | `tabs` | 27, 28, 29, 30, 31 | 229.2 | 229.3 |
  | `home` | 49, 50 | 36.1 s and 60.1 s (steps 49 and 50 of the full run of E9-sidebar-home, 08/11/2026, Windows 11, VS Code 1.145.2) | not measured |

  Observed wall time of `--group selectors --bail` (31/10/2026): 37 s in the run that passed in
  phase 2 and 50 s in the one of phase 3 (the figure is from the phase notes, not from a saved file).
  The steps 22, 24, 28 and 29 are unstable in the background (issue #117) and a group can fail once
  on a check that passes on the next run: rerun before concluding anything.
- **`--affected [ref]`** reads the files changed since the merge-base of `HEAD` and `ref` (default
  `origin/main`) plus the untracked ones, and `affected.mjs` maps each one to groups. It prints
  `affected: <groups | steps N | full | none>` with one reason per file. A cross-cutting file (for
  example `src/shared/**`, the store, `chatController.ts`, `package.json`, the fixture or
  `vscodeProcess.mjs`) or one that is not mapped means the **full** run, and so does `git` failing
  (the reason is printed). If no changed file has a visual effect (tests, Markdown,
  `test/integration/**`, `.github/**`, `affected.mjs`, `harnessDiff.mjs`, `merge-shards.mjs`) it
  prints `affected: no changed file has a visual effect; nothing to run` and exits `0`. It does not
  combine with `--steps`, `--group` or `--shard`. The map is the `AFFECTED_RULES` of `affected.mjs`;
  add a line there when you add a file that belongs to an area.
- **`run.mjs` and `steps.mjs` are no longer cross-cutting as a block** (tooling/visual-ci-parallel,
  issue #199). `harnessDiff.mjs` compares the file at the base with the one on disk as a
  *skeleton*: in `run.mjs` every `await step('<id>', …)` statement is replaced by a marker, in
  `steps.mjs` every entry of `STEPS` is taken out. If the skeleton is the same, only the steps whose
  body (or entry) changed are selected (`affected: steps 51`), **plus the step that follows each one
  in canonical order** (`STEP_IDS`), printed as `-> steps 49 (+ next 50)`: state leaks forward (the
  end of steps 49/50 once broke 50/51 in a full run) and a per-step diff cannot see it; the next
  step brings its `needs` as any selected step does, and the last step has none. An id that is not
  in `STEP_IDS` gives `full`. A fabricated check of 49 gives `steps 49 (+ next 50)`. A top-level helper that changed, a
  reordering, duplicate ids or a file that does not parse still gives `full`. A change that is only
  `budgetS` in `steps.mjs` selects nothing, because it cannot change a check. Real result, read from
  git on 10/11/2026 (not a unit test): the range `d17ea32..bf1f0c7` (README, `affected.mjs`,
  `run.mjs` with step 51, `steps.mjs` with entry 51) gives `affected: steps 51` (plus its `needs`),
  where before it gave `full` (step 51 is the last one, so no next step is added); the range `d8ba69f~1..d8ba69f` (steps 49 and 50) still gives `full`,
  correctly, because that commit also added `HOME_PROBE_SOURCE` to the helpers (`run.mjs`: "code
  outside the steps changed"; `steps.mjs`: steps 49, 50). Source: Engram
  `tooling/visual-ci-parallel/implementation-1`.
- **`--list`** prints the selection (and `FULL RUN (all N steps)` when nothing filters) and exits `0`
  before starting VS Code, so it is the cheap way to see what a flag combination does. With
  `node test/visual/run.mjs --list` nothing is built; `npm run test:visual -- --list` runs the
  build scripts first, because npm runs them before `run.mjs`.
- **Banner.** Every filtered run starts with `PARTIAL RUN (steps …): not evidence for a commit` and
  a `groups touched (prerequisites included):` line. A filtered run is NEVER the evidence of a commit.

### Budget per step

Each step has a `budgetS` in `steps.mjs`: the larger of its duration in two full runs of
30/10/2026 (the phase-0 baseline and the first phase-1 run, each with 0 FAIL), times 1.25, rounded up
to the next multiple of 5 s. `== timings` appends `over budget (N s)` to a step that exceeds it. It
is a signal, not a failure: it never prints `warn` or `FAIL` and does not change the exit code, so
`compare-runs` does not see it. A new step declares its group and its budget when it is added.

Since tooling/visual-stability (issue #210) the `budgetS` literals do not count in the code
fingerprint (`fingerprint.mjs` rewrites them to `budgetS:0` in `steps.mjs` before hashing), so
recalibrating a budget no longer makes a saved full run stale. `groups`, `needs` and the rest of
`steps.mjs` still do. One consequence: `shardPlan` cuts by `budgetS`, so a merged CI output can
"cover" a tree whose shard boundaries moved; the steps adjacent inside a shard are kept, only which
step starts in a fresh VS Code may differ.

### Shards and CI

Since tooling/visual-ci-parallel (issue #199) a pull request to `main` runs `test:visual` in CI,
split in parallel. Every figure below was read in the runs named next to it (Engram
`tooling/visual-ci-parallel/implementation-0`, `-2-ci`, `-escala-125`); the workflow is
`.github/workflows/visual.yml`.

```sh
node test/visual/run.mjs --shard 2/4 --list     # which steps shard 2 of 4 owns, and their needs
npm run test:visual -- --shard 2/4              # builds first; runs only that shard
```

- **`--shard i/N`** (also `--shard=i/N`) runs a contiguous piece of the canonical step order.
  `shardPlan(n)` in `steps.mjs` picks the cut that minimises the largest sum of `budgetS`
  (contiguous, so almost every step keeps the predecessor it has in a full run, which matters for
  state that leaks from one step to the next). With the current budgets and N=4 the shards own steps
  0-24, 25-33, 34-41 and 43-51 (sum of `budgetS`: 420, 425, 435 and 425). `needs` are added as in
  `--steps` (shards 2 to 4 add step 1). It is incompatible with `--steps`, `--group` and
  `--affected` (exit `2`). A shard is a **PARTIAL run**: it prints the PARTIAL banner plus
  `SHARD i/N owns steps …` and is not evidence on its own.
- **Jobs.** `shard` runs 4 jobs at once on `windows-latest` (`fail-fast: false`, so a red shard does
  not hide the others): set the display to 1920x1080, `npm ci`, print the fingerprint, run its
  shard, upload its output. Then the `visual` job on `ubuntu-latest` (it needs no `npm ci`: it only
  imports `steps.mjs`) downloads the 4 outputs and runs `node test/visual/merge-shards.mjs`, which
  checks that they are the pieces of one split of one tree (same fingerprint, same N, every shard
  once, none `--bail` or `--with-copilot`, the owned steps are exactly all the steps) and writes
  `visual-full-merged.txt` with the shape of a full run. Exit code of the merge: `0` valid and every
  shard passed, `1` valid but some shard failed (the file is still written, without "all visual
  checks passed"), `2` invalid (a shard missing, another fingerprint…; no file, so a bad merge never
  looks like evidence). The check to require on `main` is the job named `visual`.
- **Only the merge is evidence**, never a shard. Download it from the run (kept 14 days) and check it
  against your tree:

  ```sh
  gh run download <run-id> -n visual-full-merged
  node test/visual/fingerprint.mjs --check visual-full-merged.txt
  ```

  Exit `0` means the merge covers the tree you have AND ended "all visual checks passed". Cite it by
  its run id (and the commit it ran on), not by a local path.
- **Environment, VERIFIED in the spike.** Run 42796747026 (10/11/2026, `windows-latest` image
  20261103.298.1): Windows Server 2025 Datacenter 10.0.26100, an interactive console session
  (SessionId 2, `UserInteractive` true), and the screen starts at 1024x768. `Set-DisplayResolution`
  to 1920x1080 works (work area 1920x1032) and the run then printed `window 1440x900 CSS px, DPR 1`
  and `system focus true`; the clipboard worked (step 20 printed "clipboard saved (image)" and
  "restored (image)"). Runs 42805513483 and 42806479242 tried to get DPR 1.25: `Set-DisplayResolution`
  accepts 2560x1600, 2560x1440, 1920x1440 and 1920x1200 **without error** but the screen stays at
  1024x768 (read with WMI `Win32_VideoController`); only up to 1920x1080 applies. At DPR 1.25 that
  leaves 1536x825 CSS px, less than the 1440x900 `run.mjs` needs. So **CI runs at DPR 1 and the
  125 % scale is covered only by local runs**; a check that depends on the scale can pass in CI and
  fail locally, or the reverse. The workflow must therefore not trust that cmdlet silently: read
  the real mode afterwards.
- **Wall clock and fingerprint.** Run 42801586833 (two attempts, 10/11/2026): about 8 minutes from
  the first shard to the end of `visual` (10:43:46 to 10:51:44, and 10:53:09 to 11:01:32), with
  262-331 s of `test:visual` per shard. The fingerprint computed in CI equals the local one for the
  same tree, so `--check` recognises the merge as belonging to it. The 5-6 minutes that the issue
  hoped for were not reached with N=4 (HYPOTHESIS: more shards would help; not tried).
- **`compare-runs` only between runs of the same environment**: CI with CI, local with local. A CI
  merge against a local run shows differences that are the scale and the machine, not a regression.
- **`visual` also runs on a pull request that changes only docs** (about 10 minutes, free on public
  repositories): the workflow does not look at `--affected`.

### Fixed waits

`run.mjs` has two kinds of wait that are not a condition: `await sleep(` and `.waitForTimeout(`
(`rawSleep`, the mechanism inside `waitFor`, is not one). Each one carries, on its own line or in the
block of `//` lines right above it, either `// negative window: …` (the check is that something does
NOT happen, so it cannot be replaced by a condition) or `// kept: …` (a dodge for a known cause, said
in the comment). `test/visual/waits.test.mjs` fails otherwise, so a new fixed wait cannot be added
without saying why.

- A negative window is shortened only if a positive wait comes first (wait for the thing that must
  happen, then watch a short window for what must not).
- **`waitIdle` and its floor of 2 s are not touched**: that was reverted twice. Do not remove existing
  `waitIdle` calls either; only avoid adding new ones.
- Figures, from `== waits` (milliseconds of `sleep` / `waitForTimeout` / floor of `waitIdle`, and
  expired `waitFor`s). Before: the CI base (attempt 1 of run 42801586833, the 4 shards added up):
  213970 / 15494 / 80128 and 19 expired. After: the full run of tooling/visual-ci-parallel on its
  final tree (local, DPR 1.25, 10/11/2026): 168110 / 15472 / 81070 and 1 expired. **They are not comparable one to one**: different environments (CI at DPR 1 on a runner, local at
  DPR 1.25 on a PC), so read the direction, not the difference. Engram
  `tooling/visual-ci-parallel/implementation-3` and `…/full-run-f3`.

### Code fingerprint

**The fingerprint is only valid for `test:visual`.** It hashes neither `test/integration/**` nor
`.vscode-test.mjs`, so it says nothing about the integration suite (rerun it whole when the
CODE changed: comments, README and markers do not count, and whoever changes a file judges it from
the diff). Every run prints `fingerprint <sha256>` before VS Code starts;
`npm run test:visual` builds just before `run.mjs`, so the hash is the tree that build saw, while
running `node test/visual/run.mjs` over a stale `dist/` makes the line lie. The run also saves a
manifest of per-file digests in `.vscode-test/fingerprints/<hash>.json` (one file per tree: it is
accumulated by hash, never overwritten, and the run does not prune them). Afterwards:

```sh
node test/visual/fingerprint.mjs --print                        # the hash of the tree as it is now
node test/visual/fingerprint.mjs --check .vscode-test/run.txt   # does that saved run still cover it?
```

`--check` exits `0` if the run covers the tree AND ended "all visual checks passed" (and was not a
`--bail` run), `1` if it is stale (it names the changed files, and what `--affected` would run for
them, when the manifest exists), `2` if the output has no `fingerprint` line and `3` if the hash is
the same but the run is not evidence (it failed, was cut, or was `--bail`). The point: a change of comments, formatting, line endings or types must not
make a 9-minute run stale, while a change of code must. The following summarises the header of
`fingerprint.mjs`; the header is the source, this is a summary and not a copy.

How: every hashed source file goes through `esbuild.transformSync` (comments dropped, spacing and
CRLF normalised, TypeScript types erased), and the sha256 of the sorted (path, output) pairs is the
fingerprint. VERIFIED (30/10/2026, Windows 11, esbuild 0.28.2, `transformSync` on two hand-written
variants of each file): a ts, a tsx and a css file with different comments and line endings gave
identical output.

What is hashed:

- `src/**` and `webview-ui/src/**` except tests (`*.test.*`, `*.spec.*`), Markdown and
  `tsconfig*.json`. `src/extension/test-fixtures/**` IS hashed: the synthetic opencode is the
  server the run drives, so a change there moves the checks (and `selectForFiles` calls it
  cross-cutting).
- `test/visual/*.mjs` except tests, `compare-runs.mjs`, `fingerprint.mjs` and `merge-shards.mjs`
  (post-processors that never feed the run) and `affected.mjs` and `harnessDiff.mjs` (they only
  choose which steps to run, never change a check). `run.mjs`, `steps.mjs`, `vscodeProcess.mjs` and
  `webviewCdp.mjs` ARE the harness. Adding those three exclusions (tooling/visual-ci-parallel,
  10/11/2026) changed the fingerprint once: any saved output from before that branch is stale for
  the new tree and `--check` will say so. The same happened once with tooling/visual-stability
  (11/11/2026): `steps.mjs` is hashed with every `budgetS:N` literal rewritten to `budgetS:0`, so
  the digest of `steps.mjs` changed once and a budget change no longer moves it.
- Raw (line endings normalised): `package.json`, `package-lock.json`, `esbuild.mjs`,
  `webview-ui/build.mjs`, `webview-ui/vite.config.mts` and `webview-ui/index.html` when it exists
  (today it does not: Vite's HTML is generated).
- `media/**` (the icons the run captures), without compiling: text files (`.svg`, `.json`,
  `.html`, `.txt`) with normalised line endings, anything else as raw bytes.

What the fingerprint does NOT see (a stale run can hide any of these):

- the VS Code version (the run prints "Validated version" apart);
- `node_modules` changed without a lockfile change, and the Node version;
- any file outside the list: `.vscode-test.mjs`, `test/integration/**`, `scripts/`, `docs/`, tsconfigs, the
  opencode binary the run does not use (it uses the synthetic one);
- a change that only alters types: it does not alter the runtime, `check-types` covers it;
- a comment that changes behaviour at runtime (none known; `esbuild` keeps `/*! legal */`
  comments only when asked, and here they are dropped);
- an untracked or ignored file that the code imports from outside the list;
- the OS and the display: a run on Windows says nothing about macOS or Linux.

### What to run when

| Moment | `test:visual` | Integration |
|---|---|---|
| Iteration of the developer | `--affected --bail` (or `--group`) | `--label` of what was touched |
| End of a phase or of a round of fixes | `--affected`, saved to a file | the affected labels |
| Evidence of the commit, ONCE per task and on the final tree | the full run, saved to a file | the full run |
| The pull request to `main` | the merged output of the `Visual` workflow of the PR (`visual-full-merged.txt`) plus `fingerprint --check` on it (see "Shards and CI") | not covered by the `Visual` workflow |
| Before a release, and when a change touches something scale-sensitive (measures, layout) | a full run LOCAL at 125 % | the full run |
| After the full run | `fingerprint --check`: same hash, it still holds; changed only in files of some groups, rerun those groups to a file; cross-cutting, the full run | no fingerprint: rerun it whole (about 200 s) if the CODE changed (comments, README and markers do not count; judged from the diff), `test/integration/**` and `.vscode-test.mjs` included |

- Before this, a task paid between 2 and 5 full runs (20-45 minutes of `test:visual`, counted from
  the saved outputs of E8-slash-commands, E9-context-menus, E9-chat-location, E9-sessions-sidebar
  and E9-tab-requests). The policy, not the speed of one run, is what saves the time.
- **A filtered run (`--steps`, `--group`, `--affected`, `--shard`, `--bail`) is never the evidence
  of a commit** (rule 6 of `.claude/CLAUDE.md`): the evidence is the full run (on a pull request,
  the merge of its shards) plus, when
  `fingerprint --check` says the tree changed afterwards, the groups it names, with their own
  fingerprint.
- A round that only touches headers, README or marks does not change the hash, so it relaunches
  nothing.
- **The 10 minutes are per area.** A change in one area (the groups of the table above) is verified
  in about the time of its row. A file that `--affected` sends to the full run (a transversal one)
  costs the full run plus the whole integration suite: about 13 minutes, not 10.
- Save the output of the runs you may want to cite
  (`npm run test:visual > .vscode-test/<name>.txt 2>&1`): `--check` and `compare-runs` read it.

The ids 24 and 25 (issue #33) were added later and were run with `--steps 24,25` and `--steps 25`
(28/10/2026, Windows 11, VS Code 1.144.0), not with `--bail`; the 24 needs the 1 because it drives
the chat, the 25 needs nothing because it starts its own windows. The 26 (issue #36) was run with
`--steps 26` (29/10/2026, Windows 11, VS Code 1.144.0); it needs the 1 because it drives the chat.
The 27 (issue #77, the chat in editor tabs) needs the 1 because it starts from the side bar chat;
its times come only from the full run (see Duration above), not from a run of its own. The 28
(issue #77, delivery E2, the tabs after Reload Window) needs the 1 for the same reason; its times
come only from that same full run (see Duration above); no `--steps 28` run is the source of any
figure, because the step's prologue changed after the last one. The 31 (issue #77, delivery E5, the
default of `chatLocation`) needs the 1 because it starts from the side bar chat and sends a prompt;
its times come only from a full run.

Every id up to 23 was run alone with `--steps <id> --bail` on 28/10/2026 (Windows 11, VS Code 1.143.1). 24
passed on the first try; the 7 failed ("the answered-request lines are the same after Restart
Server ([] -> [])") until its `needs` became the step 5, and then passed twice. "Step" is the time
of the step itself, "Total" the `total … since VS Code was started` of that run (it includes the
added steps):

| Id | What runs | Step (s) | Total (s) |
|---|---|---|---|
| 0 | 0 | 9.3 | 13.5 |
| 1 | 1 | 1.2 | 4.3 |
| 2 | 1, 2 | 8.0 | 12.7 |
| 3 | 1, 3 | 4.7 | 9.0 |
| 4 | 1, 2, 4 | 2.1 | 14.5 |
| 5 | 1, 5 | 2.7 | 6.8 |
| 6 | 1, 5, 6 | 3.7 | 10.8 |
| 6b | 1, 5, 6b | 3.3 | 11.0 |
| 7 | 1, 5, 7 | 4.9 | 11.4 |
| 7b | 1, 2, 7b | 10.0 | 22.6 |
| 8 | 1, 5, 6, 6b, 8 | 2.6 | 16.6 |
| 9 | 1, 2, 9 | 24.9 | 37.4 |
| 10 | 1, 2, 9, 10 | 10.5 | 47.1 |
| 11 | 1, 11 | 8.0 | 12.6 |
| 13 | 1, 13 | 5.3 | 10.4 |
| 14 | 1, 14 | 6.8 | 10.9 |
| 15 | 1, 15 | 21.0 | 25.3 |
| 16 | 1, 2, 16 | 27.8 | 39.6 |
| 17 | 1, 17 | 6.3 | 10.4 |
| 18 | 1, 18 | 9.1 | 13.2 |
| 19 | 1, 19 | 12.7 | 16.8 |
| 20 | 1, 20 | 13.4 | 17.2 |
| 21 | 1, 21 | 2.5 | 6.9 |
| 22 | 1, 2, 22 | 15.5 | 27.4 |
| 23 | 1, 23 | 18.0 | 22.2 |
| 24 | 1, 24 | 39.1 | 61.5 incl. the 23 (`--steps 23,24`) |
| 25 | 25 | 15.0 | 18.5 (with D0, the step took 17.7 s in the full run of E9-default-editor, 30/10/2026) |
| 26 | 1, 26 | 29.2 | 32.8 |
| 27 | 1, 27 | in the full run | in the full run (see Duration above) |
| 28 | 1, 28 | in the full run | in the full run (see Duration above) |
| 29 | 1, 29 | in the full run (78.9 s) | in the full run (see Duration above) |
| 30 | 1, 30 | in the full run (43.2 s) | in the full run (see Duration above) |
| 31 | 1, 31 | in the full run (13.8 s) | in the full run (see Duration above) |
| 33 | 1, 33 | not measured yet (budget 40 s is an estimate) | in the full run |
| 34 | 1, 34 | 110.0 s in the full run of E9-sessions-organize (1/11/2026, 705.8 s in total; the budget is 120 s); 65.9 s in `--group sessions`, the same day; 67.0 s in the full run of tooling/visual-ci-parallel on its final tree (10/11/2026, no FAIL; one wait of 8 s expired) | in the full run |
| 35 | 1, 35 | 21.2 s in the full run of E10-config-views (1/11/2026, 697.2 s in total); 21.4 s in `--group config`, the same day (the budget is 120 s, an estimate) | in the full run |
| 36 | 1, 36 | 34.2 s in the full run of E10-config-views (1/11/2026); 34.3 s in `--group config`, the same day, before the cells F1, F2, K1-K3 and Copy link of E10-settings-followup; 38.6 s in `--steps 36` and 38.2 s in `--group config` with them (2/11/2026; the budget is 50 s); 38.7 s in the full run of E10-settings-followup on the final tree (2/11/2026, "all visual checks passed") | in the full run |
| 37 | 1, 37 | 30.2 s in the full run of E11-publish-prep (2/11/2026; the budget is 40 s); 30.7 s in `--steps 37`, the same day, before the budget was recalibrated | in the full run |
| 38 | 1, 38 | 19.9 s in the full run of E10-mods-compose-no-send on its final tree, with the compose cells M9a, M9b and M9d (4/11/2026, 799.4 s in total, "all visual checks passed"; 19.9 × 1.25 is 24.9, so the budget of 25 s holds); 16.3 s in the full run of E10-mods (2/11/2026, 776.4 s in total); 16.8 s in the previous full run that passed it | in the full run |
| 39 | 1, 39 | 12.1 s in the full run of E10-mods-hardening on its final tree (4/11/2026, 800.8 s in total, "all visual checks passed"); 12.3 s in its first full run before the rebase (795.2 s, with P7 and P8, which wait 2.5 s; the budget is 20 s; that run's FAILs were F2 of step 36, [#171](https://github.com/sergwei/open-vs-code/issues/171), and the dark popup of step 16, both green in `--steps 16,36` right after); 12.7 s with `--steps 39` (3/11/2026); 9.5 s in the full run of E10-mods before P7 and P8 | in the full run |
| 40 | 1, 40 | 23.0 s in the full run of E10-mods-hardening on its final tree (4/11/2026) and 23.6 s in its first one (the budget is 40 s, set from the 29.7 s of the full run with the P6 of #158, 3/11/2026); 24.3 s in the full run before that P6 (3/11/2026) | in the full run |
| 41 | 1, 41 | 11.7 s in the full run of E10-mods-slash-menu (4/11/2026, 819.2 s in total; the budget is 15 s; that run's only FAIL was F2 of step 36, [#171](https://github.com/sergwei/open-vs-code/issues/171)) | in the full run |
| 43 | 1, 43 | 13.1 s in the full run of E3-request-tabs on its final tree (07/11/2026, Windows 11, VS Code 1.145.2, 863.5 s in total, "all visual checks passed"; the budget is 20 s: 13.1 times 1.25 is 16.4, rounded up to a multiple of 5; it replaced the estimate of 60, #182) | in the full run |
| 44 | 1, 44 | 28.7 s in the full run of E3-work-mode (07/11/2026, Windows 11, VS Code 1.145.2; the budget is 40 s: 28.7 times 1.25 is 35.9, rounded up to a multiple of 5) | in the full run |
| 45 | 1, 45 | 34.8 s, the slowest of three `--steps 45 --bail` runs of E10-mod-toggles (34.3, 34.8, 34.5; 07/11/2026, Windows 11, VS Code 1.145.2) after the review round removed two waits that expired for 20 s each (the first runs measured 53 s). The budget of 45 s is an ESTIMATE from that run (34.8 times 1.25 is 43.5, rounded up to a multiple of 5), not from a full run: the next branch that runs one recalibrates it | in the full run |
| 46 | 1, 46 | 17.0 s in the full run of E10-settings-redesign on its final tree (08/11/2026, Windows 11, VS Code 1.145.2, 940.5 s in total, "all visual checks passed"). The budget of 60 s is still the first ESTIMATE (24 theme cells and 6 drags); a full run recalibrates it | in the full run |
| 47 | 1, 47 | 13.6 s in the full run of E10-settings-redesign on its final tree (08/11/2026, the same run as step 46). The budget of 40 s is still the first ESTIMATE; a full run recalibrates it | in the full run |
| 48 | 1, 48 | 9.1 s in the full run of E10-settings-redesign on its final tree (08/11/2026, the same run as step 46). The budget of 30 s is still the first ESTIMATE; a full run recalibrates it | in the full run |
| 49 | 1, 49 | 36.1 s in the full run of E9-sidebar-home just before the budgets were set (08/11/2026, Windows 11, VS Code 1.145.2; that tree differs from the final one only in these two `budgetS`; the budget is 50 s: 36.1 times 1.25 is 45.1, rounded up to a multiple of 5; it carries an 11.5 s negative window). That run had one FAIL, a check of step 25 (see the step 25 note below), and none in this step; the full run on the final tree passed every check, with this step at 35.9 s; 34.5 s in the full run of tooling/visual-ci-parallel on its final tree (10/11/2026, no FAIL) | in the full run |
| 50 | 1, 50 | 60.1 s in the same full run, 59.4 s in the last one (the budget is 80 s: 60.1 times 1.25 is 75.1, rounded up to a multiple of 5; four prompts and four matrices of 8 cells); 40.0 s in the full run of tooling/visual-ci-parallel on its final tree (10/11/2026, no FAIL) | in the full run |
| 51 | 1, 51 | 47.2 s in `--steps 51` on the final tree of E2-subagent-monitor (08/11/2026, Windows 11, VS Code 1.145.2, "all visual checks passed"); 45.0 s in the earlier full run, before child B got a cost. The budget of 60 s is 47.2 times 1.25 (59) rounded up to a multiple of 5; the full run on the final tree took 47.6 s (the same 60), with no FAIL in this step; 37.5 s in the full run of tooling/visual-ci-parallel on its final tree (10/11/2026, no FAIL (it printed the #200 warn once, in "first round")) | in the full run |
| 53 | 1, 53 | ESTIMATE of 65 s (E10-settings-sections, PR3 of #186, plus the shell row of #205 with its select, override hint and two writes to the fake): 48 section cells (3 widths x 4 themes x 4 sections) and 8 navigation cells, 12 theme changes, 3 side bar drags, a Reload Mods with two Worker starts and 6 mouse flows. Nobody has timed it in a full run: the next branch that runs one recalibrates it | in the full run |
| 54 | 1, 54 | 25.9 s and 23.9 s in the two consecutive `--steps 54,55` runs of the final tree of E2-chat-panel-tabs (12/11/2026, Windows 11, VS Code 1.146.0, both "all visual checks passed", 0 expired waits; earlier trees took 23.7-23.9 s; saved locally as `final-visual-1.txt` and `final-visual-2.txt` in `.vscode-test/`). The budget of 35 s is an ESTIMATE from those runs (25.9 times 1.25 is 32.4, rounded up to a multiple of 5), not from a full run: the next branch that runs one recalibrates it | in the full run |
| 55 | 1, 55 | 17.8 s and 17.8 s in the same two consecutive `--steps 54,55` runs of the final tree of E2-chat-panel-tabs (12/11/2026, 0 expired waits; an earlier tree took 28 s because a Stop did nothing and the turn ended by itself). The budget of 25 s is an ESTIMATE from those runs (17.8 times 1.25 is 22.3, rounded up to a multiple of 5), not from a full run | in the full run |
| 56 | 1, 56 | ESTIMATE of 40 s (issue #236): one turn, 7 side bar drags, two hides and shows, a switch to a chat tab and back. Run alone it takes far less (see the PR of the issue); nobody has timed it in a full run: recalibrate from the first one | in the full run |
| 52 | 1, 52 | ESTIMATE of 40 s (E10-settings-mcp, PR2 of #186): 12 row cells (3 widths x 4 themes, the open details of 1080 and 300 px inside the same loop), 3 side bar drags and 4 flows; the step 47, with 16 theme cells and 6 drags, took 13.6 s in the full run of 08/11/2026. Nobody has timed it in a full run: the next branch that runs one recalibrates it | in the full run |

Step 25 note (full run of E9-sidebar-home, 08/11/2026): the run failed ONE check of step 25, "the
installed copy resolves %command.showLogs.title% from package.nls.json … no raw key ([])" (the
palette listed no command). Step 25 alone passed 3 of 3 the same day (one run before that full run and two after), and that
check passed in 12 other logs: it is treated as intermittent, with no verified cause. The full run on
the final tree (08/11/2026) passed every check, step 25 included.

The 16 needs the 2 because its "ArrowUp with the popup closed recalls the last prompt" reads a
prompt history that an earlier step fills; 4, 7b, 9 and 22 need a conversation open (the 2's), and
the 10 expects the EMPTY view the 9 leaves. Each of these was run once alone, so an intermittent
failure would not show in the table.

### Window size

The run **sets the window to 1440x900 CSS px** (`window.resizeTo` over CDP; 1440x900 is, as far as
we read, VS Code's own default for a new window with a folder) and prints it before the first step,
with the device pixel ratio and the screen's work area: `window 1440x902 CSS px, DPR 1.25, screen
work area 4096x1152`, and in step 1 the width of the webview. If the measured size is not the
requested one (a work area smaller than 1440 px, say) the run is meant to exit with `2` and say so,
instead of going on with a layout nobody chose (that path has not been executed).

Why: until 27/10/2026 it inherited the size of the monitor VS Code opened on. The window of the
failing runs of 25/10/2026 was 1080 px wide (the captures were 1080x900 at DPR 1), probably a
vertical monitor that VS Code clipped to; the side bar was probably about 270 px, and ten checks
failed (steps 9, 10, 11 and 15) with no code change. When a run fails and the same tree passed
before, compare these lines (and the screenshot size) first.

The window size does NOT change the side bar width (seen: it stayed 300 px after a resize). So step
15 measures the failed tool card a second time in a 1080x900 window with the side bar dragged to
270 px (`setSideBarWidth`, the real mouse on the sash; 270 is a HYPOTHESIS for what a window that
opened 1080 px wide gets), then restores the theme, the side bar (to the width measured before) and
the window, and measures again. Before that it checks that, at the default side bar width, the
Edit, Write, Grep, Fetch and failed headers take one line each. The checks of steps 9, 10 and 11
still run with the default 300 px side bar.

## What it does

Every step is asserted; nothing is skipped because of what a model did.

| Step | Checks (assertions) | Screenshots |
|---|---|---|
| 0 setup guide (E2, #85) | VS Code starts with `openVsCode.opencodePath` at a file that does not exist and the fixture's `.down` marker in place: the guide "Set up opencode" replaces the view (no header, no prompt box), step 1 says "Failed" in words and names the searched path; at 300 px, ~900 px and under 200 px, in the 4 themes: text block >= 60 % of the guide, no sideways overflow, contrast >= 4.5, buttons BELOW the text when narrow. issue #86: "Choose binary…" is pressed and the dialog cancelled (while open the button is `aria-disabled` and step 1 still says Failed; Escape gives it back), then pressed again with the fixture's `.slow-version` marker in place (`--version` waits up to 8 s): step 1 says "Checking…" with a spinner, one line `Checking <path>…` and the hidden region "Checking the opencode binary…", measured at 300 px in the 4 themes (contrast >= 4.5, a `warn` names any theme the 8 s window missed); "Choose binary…" is pressed with the real mouse and the path typed in VS Code's file dialog (plan B, `writeSettings`, if the dialog refuses the `.mjs`: printed as a `warn`); step 1 turns done and step 2 fails (marker); issue #87: no native OpenCode notification (toast or notification center, the latter opened from the palette) while the guide is shown, read 4.5 s after the guide appeared (past the 3 s grace period of `CHAT_SHOW_GRACE_MS`) and again 1.5 s after step 2 fails (without the grace period in `chatSurfaceGate.ts` the first check FAILS; a notification center that cannot be opened or read also FAILS both checks, because it is "not measured", never "0 notices"); the marker is deleted, Restart is pressed and the normal empty state returns | `00-guide`, `00b`, `00c-server-down`, `00c-checking-<theme>` (the "Checking…" state, one per theme), `guide-<width>-<theme>` |
| 1 empty state | the app root says `data-connection="connected"` (there is no visible "Connected" line), title "Untitled session", New session button, suggestions; it also prints the diagnostic lines `window 1440x902 CSS px, DPR 1.25, screen work area 4096x1152` (before the step) and `webview 298 CSS px wide`, so an environment difference shows in seconds | `01-empty` |
| 2 Markdown | a `MARKDOWN` reply streamed in deltas (the shot at 3 s sees an unfinished block); code actions, highlighting, a rendered table, no inline `style`, only http(s)/mailto links, click on `src/sample.ts:20` gives `Ln 20`, New file gets a language | `02a`, `02b`, `02c` |
| 3 Stop | a `LONG` reply (the numbers 1 to 400, about 16 s); Stop visible, Escape stops, a neutral "Stopped" note (message level) with no `role="alert"` and no red box, ArrowUp recalls the prompt | `03a`, `03b` |
| 4 themes | code and token contrast >= 4.5 (tokens only in the high-contrast themes; weak tokens elsewhere are warnings) | `04-theme-{light,dark,hc-dark,hc-light}` |
| 5 permission | `ASK_PERMISSION` in a new session: toast and badge with the view hidden, focus in the card, the "Always" panel has one primary button, "Allow once", badge cleared, and an "Allowed once" line under the tool in the conversation (not in the dock, not an alert) | `05a`-`05d` |
| 6 question | "Allowed once" survives the next prompt; `ASK_QUESTION`: question card shown and focused, option B answered, gone, and an "Answered … Letter: B" line in the conversation | `07a`, `07b` |
| 6b reject | a plain Reject (never Always): the turn ends, a "Rejected" line under the tool, no alert, no red box, earlier lines still there | `07c` |
| 7 Restart Server | same conversation and title afterwards, and the same answered-request lines (the fixture relaunched keeps the conversation in its state file) | `08a` |
| 7b error card (E2, #85) | the prompt `CRASH` makes the fixture exit mid-turn and leave `<state file>.down`; the card "opencode could not start" (role alert) appears at the end of the conversation with the history visible, no guide, the box says "Waiting for opencode…" and stays editable, Send blocked; same layout rounds as step 0 (300 / ~900 / < 200 px, 4 themes, text >= 60 %, contrast >= 4.5, buttons below when narrow); marker deleted, Restart pressed, same session, card gone | `07b-card`, `card-<width>-<theme>` |
| 8 Reload Window | same conversation and title afterwards; "Answered … Letter: B" and "Rejected" are read back from the tool blocks; "Allowed once" is asserted GONE, because the server keeps no trace of an allowed permission and the host memory dies with the window. Against the fixture this checks the host's side only | `09` |
| 9 sessions (#20) | the Sessions button opens a list with groups, times and exactly one open session marked in the four themes; focus in the search box, ArrowDown enters the list with a visible focus, Escape returns the focus to the button; New session leaves the empty view and creates NO session; the first prompt creates it (a `LONG` one, so it is still running: it says "Running" in text); in-line rename shows in the row AND the header; the search finds only that session, case-insensitively; clicking another row opens it and closes the list (rows are pressed with `clickRowMain`, left of the hidden Rename/Delete overlay, and it throws if the pointer would land elsewhere); Delete asks in the MODAL dialog of VS Code (named session, "cannot be undone"), Cancel keeps everything, Delete removes it and empties the view with no "deleted outside" notice | `10a`-`10i` |
| 10 fork and subagents (#21) | every user message (not the assistant's) has a "Fork from here" named after it; the action bar shows on hover (that message's only) and on Tab with a focus ring; the fork opens with only the first exchange, a "Forked from" crumb, the prompt refilled with the forked text and focused, and a "Fork" word in the session list; the crumb returns to the intact original. Then a `SUBAGENT` turn: the block gets "Open subagent session", the child shows a "‹ parent" crumb that goes back, and the parent lists "Subagent sessions (1)" that opens it again | `11a`-`11h` |
| 11 agent and model chip (#23/#24, E2 #85) | the prompt bar has ONE chip "agent · model ▾" named "Agent and model: …" with a connection dot, and the header no longer has the marker; its panel opens upwards with the focus on the current agent, the Agent column (Build, Plan and the fixture's custom agent `docs`, one current) beside the Model column (grouped by provider, one model marked current), columns stacked only under 360 px of container, shot in the four themes; clicking the search box and typing a name filters, ArrowDown enters the list with a visible focus, Enter picks, leaves the panel open and the focus on the chosen row, and Escape then closes it and returns the focus to the chip (a choice never closes the panel, 01/11/2026); a press outside the panel closes it; Plan by mouse (the panel stays open, the focus on its row), Tab reaches the chip with a ring, Enter opens, ArrowUp/ArrowDown move between agents, Enter on an agent row picks it and does NOT send the prompt; a prompt makes the reply read "Plan · " plus the chosen model's name; the next new session proposes the last used model and Build; the `openVsCode.defaultModel` setting beats the last used model, a malformed value is reported once and ignored; reopening the session shows its model and agent. **Rewritten on the chip in E2 phase 3; its first full run was the one of phase 4 (27/10/2026), all green; the checks of 01/11/2026 (a choice leaves the panel open; pressing the chip with the panel open closes it, `aria-expanded="false"`) ran in `--steps 11,14` (01/11/2026, Windows 11, VS Code 1.144.0, 125 ok, "all visual checks passed"); and the full run of the final tree passed too (01/11/2026, 1471 ok, "all visual checks passed")** | `12a`-`12h` (step 11's shots use the prefix `12`; there is no step 12) |
| 13 attachment (review #1015 S1) | a real file is picked with the "Attach file…" item of the "+" menu, pressed with the real mouse (VS Code's own file dialog, `files.simpleDialog.enable`), shows as a chip, and the prompt sent with it leaves (the message shows the file, the chip is gone, no alert) with no exception: the pre-fix code threw `DataCloneError` here | `13a`, `13b`, `13c` |
| 14 reasoning variant (#61) | the fixture's catalog has two models with variants (low, high) and one without (`tiny-context`); the model without variants has no Reasoning section; for the other one the chip shows no level (Default) and the Reasoning section of its panel (Default current + the catalog ids) opens with the real mouse, shot closed and open in the four themes; choosing a variant leaves the panel open with the focus on that row and the chip ends in the level after a middle dot (for example `· low`); a model and then its level in ONE opening (Sergio's case, 01/11/2026: another model, the model with variants, its variant, no reopening, the chip shows both); Tab reaches the chip with a visible ring, Enter opens, Tab reaches the Reasoning list on the current level, ArrowUp moves, Escape returns the focus to the chip, a press outside closes it; re-choosing the same model keeps the variant, another model starts on Default; a prompt makes the reply line end in the variant; a new session proposes the last model with its variant; reopening the session shows the variant the server stored; no `style` attribute; agent, model and reasoning level set in ONE opening (the checks of 01/11/2026 ran in `--steps 11,14`, Windows 11, VS Code 1.144.0, 125 ok, "all visual checks passed"; and the full run of the final tree passed too (01/11/2026, 1471 ok, "all visual checks passed")) | `14a`-`14h` |
| 15 tool cards (#26) | one `TOOLS` prompt: the fixture plays nine tool calls (shell twice, read, edit, write, grep, glob, webfetch, an MCP-style tool); every card is folded by default (`aria-expanded=false`, no `.tool-body` in the DOM, no style attribute); for shell, read, edit and grep: Shift+Tab from the prompt box reaches its toggle with a visible ring, Enter opens it (the log keeps the same number of children) and the body is right (shell: output of `node --version`; read: the file; grep: the pattern; edit: a diff with added AND deleted lines), Space closes it; the edit diff is measured in the four themes (text contrast >= 4.5); the header of the LAST card (its `data-tool` is printed, `mcp_echo`) stays in view after unfolding it (auto-scroll); then a `BROKEN_READ` prompt: a read of the missing `src/does-not-exist.ts` fails with opencode's error, and the card must say "failed" with the first error line in the header ("·" separators), stay folded, fit its toggle (at 1440x900 and again in a 1080x900 window with a 270 px side bar, then back at the wide size), show the same line when unfolded and have an error chip and an error body with text contrast >= 4.5 in the four themes; the path button of the read card opens `src/sample.ts` in the editor | `15a`-`15f`, `15e-tool-failed-narrow`, `15e-tool-failed-narrow-hc-light` |
| 16 `@` mentions and editor context (#28/#29) | writes a second file (`src/sample-extra.ts`) so the popup has two rows (the fixture's `find` walks the served folder in this mode); typing `@sample` with the real keyboard opens a listbox with the two files (relative names), the box keeps the keyboard focus and points at the highlighted option (`aria-controls`, `aria-activedescendant`) and Send is not locked; text contrast of a normal row, the highlighted row (name and folder) and the "No files match" line is measured in the four themes (>= 4.5); one more key and Enter at once, while the rows are those of the older text, neither sends nor picks; ArrowDown moves the highlight and Enter adds the chip `src/sample.ts` AND writes `@src/sample.ts ` in the box without sending; ArrowUp with the popup closed recalls the last prompt; with a `LONG` turn RUNNING, Escape with the popup open closes it and does NOT stop the turn, a second Escape does; a real mouse press on a row picks it and the focus stays in the box; pressing the chip opens `src/sample.ts` in the editor; selecting lines 2-3 in that editor and choosing "Add selection" in the "+" menu adds the chip `src/sample.ts#2-3` (this proves the active editor is still the active editor when the focus is in the chat); sending with both chips shows both in the conversation; pressing the conversation chip of the range opens the file at "Ln 2"; no `style` attribute and no webview error | `16a`-`16f` |
| 17 context and cost line (#25) | a new session shows no line; after a normal turn (4248 tokens per step in the fixture) the dimmed line under the title reads exactly `Context 4K / 200K (2%)` with no cost (the model is free) and level `normal`; then a `COSTLY` turn on the `tiny-context` model (5000-token window) reads `Context 4K / 5K (85%) · $0.01` with level `high`. In both it is a plain `<p>` (no role, `aria-label` or `title`): the shorthand is `aria-hidden` (and carries the tooltip) and a visually hidden span holds the full sentence with exact figures, which is all a screen reader reads (not a live region); it sits right under the title bar, has no `style` attribute and fits its width; its text contrast is measured in the four themes in each state (>= 4.5). The compaction line and `/compact` are judged in step 33; a compaction here stays in the Vitest e2e | `17-context-line-{normal,high}-<theme>` |
| 18 changed files and native diff (#31) | creates `src/removed.ts` and sends an `EDIT_FILES` turn: the synthetic server changes four files of the workspace for real (a modified `src/sample.ts`, an added `src/added.ts`, a deleted `src/removed.ts`, an added binary `assets/logo.png`) and ends its step with `files`. The step presses the Changes tab (issue #188; the list used to be a closed `<details>` in the header area) and puts the Chat tab back at its end. A new session shows the empty state "No files changed in this session yet" and no list; afterwards a heading "Changed files (4)" and the always-open list sit in the Changes tab, whose badge reads 4; the rows read path, status in words and counts (`Modified · +1 −1`, `Binary`) and are buttons whose accessible name is a sentence; heading, path and status line have text contrast >= 4.5 in the four themes. A real press on `src/sample.ts` opens VS Code's diff editor in a tab titled "... (OpenCode session)" with the original line (`value2 = 2`) on the left and the new one (`value2 = 22`) on the right; Tab, Tab, Enter from the first row opens the deleted file's diff (text on the left, empty right); the added file has an empty left; the binary opens its own file, no diff editor, and the chat says there is no text diff. No `style` attribute, no webview error. Needs `diffEditor.renderSideBySide` (the step writes it) | `18a`-`18g` |
| 19 revert from a message (#32) | rewrites `src/sample.ts` and `src/removed.ts` and sends `EDIT_FILES LARGE`: "Changed files (5)", the row of `docs/big.txt` reads `Too large to diff · +1200 −0` with contrast >= 4.5 in the four themes (pending item of #31); the diff of `sample.ts` is opened and PINNED. A real press on "Revert from here" of the message hides the conversation, draws the block OUTSIDE the log ("1 message reverted", "5 files changed on disk", the rows seen from the revert, Restore and Discard for good), refills the prompt, empties "Changed files" (bounded to the visible turns) and restores the DISK for real (the test reads `sample.ts`, `added.ts`, `removed.ts`, `logo.png` and `big.txt` back); the block has contrast >= 4.5 in the four themes. A press on its `sample.ts` row opens a diff titled "(before the revert)" (left `value2 = 22`, right `value2 = 2`) while the pinned tab stays. Restore brings the messages, the list and the disk back; reverting again and pressing Discard for good raises VS Code's modal (Cancel keeps the revert, the second answer deletes the history; the files stay). Finally the pinned "Changed files" diff tab is brought to the front, `sample.ts` is written by hand with `value2 = 5`, another `EDIT_FILES` turn runs, and the tab shows `value2 = 5` on the left WITHOUT being touched (the provider's `onDidChange`, pending item of #31); no error notification, no `style` attribute, no webview error | `19a`-`19h` |
| 20 drop and paste (#30) | **Windows only** (the paste needs PowerShell to fill the clipboard: `navigator.clipboard.write` is denied in the workbench, so on macOS and Linux this step FAILS). **Writes the system clipboard** (a PNG, then text): the step first saves the text or image you had on it (in memory only, never on disk or in the log) and gives it back at the end, also when the step fails. A copy from Word, Excel or a browser comes back as plain text only (the run warns), anything else (copied files, HTML-only content) cannot be restored and the run prints a warning, and a run killed halfway does not restore either. A 1x1 PNG is put on the clipboard (PowerShell) and pasted with the real keyboard into the prompt box: the chip "Pasted image 1" appears with a thumbnail that loaded (`blob:` allowed by the CSP), the box stays empty, and a model that cannot read images (`big-pickle` in the fixture) gets one warning; a text paste writes text and no chip; the x button removes the chip; with `glm-5.3-flash-free` (reads images) the same paste raises no new warning; Send leaves with the image and the conversation shows its chip. The DROP is **synthetic** (untrusted `DragEvent`s with `resourceurls`): the box highlights with its hint "Hold Shift to drop files from the Explorer" (contrast >= 4.5 in the four themes) and the highlight goes away; a drop of a file, a folder and an outside file adds only `src/sample.ts` and raises ONE notice with the count. Last, the Explorer is shown (which hides the chat view), `src/sample.ts` is right-clicked with the real mouse and **Add to OpenCode Chat** is chosen: the chat reopens and the CHIP `src/sample.ts` must be in its DOM (the host keeps it until the new document is ready). If the paste event carried the image and no chip appeared the step fails at once; it retries only an empty clipboard. Every PowerShell clipboard call prints `clipboard <save|set-image|set-text|restore> took N ms` in the step's section (not a check; on some machines a single call stalls for 10-20 s, so the budget of this step is 20 s, calibrated with the CI). It does NOT show that VS Code delivers a real drag to the webview: that is not automated (the chat and the Explorer cannot share a side bar), see microsoft/vscode#339036 | `20a`-`20f` |
| 21 settings UI (#38) | opens "Preferences: Open Settings (UI)", types `@ext:sergwei.open-vs-code` in its search box and reads the editor's DOM (`.settings-editor .setting-item`, internal to VS Code): exactly 4 settings (the fourth is `chatLocation`, issue #77), in the manifest `order`, shown with the labels VS Code derives, `Open Vs Code: Opencode Path`, `Open Vs Code: Server Url`, `Open Vs Code: Default Model` and `Open Vs Code: Chat Location` (the extension-name prefix is VS Code's, an `id` on the category did not remove it; each label is printed in its own `ok` line); each description contains its first sentence; the `` `#openVsCode.serverUrl#` `` reference of the first setting is painted as a link (`<a>`; this step only sees the backtick form: the bare `#id#` showing as literal text was seen once by hand over CDP, VS Code 1.143.1, Windows 11, 2026-10-25, and is not a check of this step) and a real mouse click on it focuses the second setting. The editor opens in VS Code's own overlay and is closed with Ctrl+W. Like the whole run, it is checked only on Windows | `21a-settings`, `21b-settings-link` |
| 22 palette commands and shortcuts (#35) | focus in `src/sample.ts` (quick open), the REAL keyboard: Ctrl+Alt+P (Cmd+Alt+P on macOS) puts the caret in the prompt box of the chat, and again returns the focus to the editor; Ctrl+B hides the chat WHILE IT HOLDS THE FOCUS and Ctrl+Alt+P shows it again with the caret in the prompt (a stale `openVsCode.chatFocused` would send the focus to the editor instead); with text typed, Ctrl+Alt+N (only bound while the chat has the focus) leaves the empty view, keeps the draft and the focus and creates NO session (the state file of the fixture keeps its count); a `LONG` turn is interrupted from the palette with "OpenCode: Stop Response" while the editor has the focus ("Stopped" note and live region); with nothing running the same command shows "No response is running" with contrast >= 4.5 in the four themes. Key presses are only exercised with `Control+Alt` on Windows. With the "+" menu OPEN (E2 #85, phase 4), Ctrl+Alt+N still leaves the empty view and Ctrl+Alt+P still moves the focus to the editor, and both close the menu. With the CHIP panel open, Ctrl+Alt+P moves the focus to the editor and closes the panel ("with the chip panel open moves the focus to the editor and closes the panel"); Ctrl+Alt+N is not pressed with the chip panel open | `22a`-`22e`, `22c2` |
| 23 "+" menu and compact state (E2 #85, phase 4) | the "+" button ("Add context", tooltip "Add context: selection, files, images or a mention") opens a menu with Add selection, Attach file…, Attach image… and Mention a file: Enter or Space open it with the focus on the first item, the arrows wrap, Home/End jump, Escape closes and returns the focus to the button, Tab closes without dropping the focus onto the page, a press outside closes it; "Mention a file" writes `@` and opens the file popup; at 300 px, about 900 px and under 200 px, in the four themes, the "+", the chip and Send do not overlap, nothing sticks out of the view and the page does not scroll sideways; under 200 px the chip takes a row of its own at the width of the box; the menu opens inside the view with item contrast >= 4.5. At about 900 px, in the four themes, the chip panel (reconciliation C1) is judged by boxes: the Agent and Model columns side by side (not stacked), Reasoning inside the Model column under the model list, the panel inside the view with no sideways scroll, row and column-title contrast >= 4.5, and Escape closes it and returns the focus to the chip. Steps 13 and 16 open this menu to pick Attach file… and Add selection (they were loose text buttons before phase 4), and step 20 reads the Shift-drop hint on the "Attach file…" item | `23-bar-*`, `23-menu-*`, `23-chip-panel-wide-*` |
| 24 slash commands (#33) | the workspace has two project commands (`.opencode/command/hello.md`, "Say hello to someone", and `broken.md`, whose template makes the fixture answer 500) next to the fixture's `init` and `review`. Matrix of 36 cells (component x width x theme: 300 px, wide, compact; light, dark, hc-dark, hc-light): **C1** the "/" button is pressed with the real mouse, the menu opens inside the view with the four commands, and a row that is neither focused nor hovered has name and description contrast >= 4.5; **C2** typing `/` with the real keyboard opens the popup with the rows and the description of `/hello`, exactly one highlighted, the focus in the box, inside the view, with contrast >= 4.5 in a normal row and in the highlighted one; **C3** the "+", the "/", the chip and Send do not overlap and are inside the view, the page does not scroll sideways, no `style` attribute, and in the compact state the chip takes a row of its own. **C4**, one cell on purpose (behaviour, dark, 300 px): the menu with the keyboard (Enter, ArrowDown, End, wrap, Home, Escape back to the button, Space, Tab without dropping the focus to the page); a row chosen with the mouse writes `/hello` and a space and leaves the focus in the box; `/hello Ana` + Enter shows the expanded template as the user message, the fake answers and the host log says `command accepted /hello for ses_…`; `/broken` + Enter shows the 500's message and gives the draft back; `/nope hola` goes as a normal prompt; Escape with the popup open during a `LONG` turn closes the popup and does not stop it, a second one does. The compact width gives a 170 px bar (the sash does not go to 150), judged as under 200 px | `24-menu-<width>-<theme>`, `24-popup-<width>-<theme>` |
| 25 Workspace Trust (#33) | starts two more VS Code windows with the extension INSTALLED (copied into an isolated extensions dir with an `extensions.json`, because an extension loaded with `--extensionDevelopmentPath` is not disabled by Restricted Mode): a control with trust switched off, where the OpenCode item shows in the activity bar, and one with trust enabled on a folder nobody trusted. In the second the status bar says "Restricted Mode", the activity bar has NO OpenCode item, the palette lists "Manage Workspace Trust" (so it works) but no OpenCode command (a missing `OpenCode.log` is not checked: neither window opens the chat, so it would prove nothing). Mutation: with `supported: true` in `package.json` the item and the commands show up and two checks FAIL; with no `capabilities` block at all the step still passes, because VS Code 1.144.0 treats an extension with code and no declaration as unsupported (read in `workbench.desktop.main.js`), so the declaration documents and pins the behaviour. Only Windows 11 and VS Code 1.144.0 were run. **D0** (#77, E5): the control window is the closest thing here to a fresh install (the extension INSTALLED, a new profile) and starts with NO `openVsCode.chatLocation` key (`chatLocation: null` in `startVSCode`; every other window of the run carries `sidebar`). The profile file has no such key, the host log says `chat location at start: editor` (the first activation), the OpenCode icon opens the Sessions view (its New Session and Search Sessions title buttons) and no chat iframe has its centre inside the side bar after a 3 s margin; the title text and the welcome text of the view are printed as data, not judged. If F1 does not open the palette the step presses it again, up to 3 tries, and prints `palette: F1 did not open it (try N of 3)` | `25-restricted-mode`, `25a-default-editor` |
| 26 editor and Explorer context menus (#36) | the REAL right mouse button, judged in the DOM of the webview and never in the host log. **C1** right-click on a selected line of `src/sample.ts`: the editor menu lists **Add to OpenCode Chat**, **Explain with OpenCode** and **Fix with OpenCode** in that order (VS Code draws that menu in a shadow root, so the rows are read with Playwright locators). **C3** with a draft (`my draft`) in the box and lines 2-3 selected, **Explain** sends exactly `Explain what @src/sample.ts#2-3 does.` with the chip `src/sample.ts#2-3` and leaves the draft untouched. **C4** `src/broken26.ts` (two type errors, written by the step): once the TypeScript server underlines both, **Fix** sends the prompt with `Line 1` and `Line 2` of the problems. **C6** during a `LONG` turn, **Fix** goes to the prompt box (text, chip `src/broken26.ts#1-2`, the notice "OpenCode is busy: the prompt is in the box", focus in the box and nothing sent); that notice has contrast >= 4.5 in the four themes at 300 px, and the box with its five lines does not overflow at 300 px and under 200 px (dark; the bar settles at 170 px). **C2 + C5** the Explorer is shown (the chat view is hidden) and two files are selected: the menu lists **Add to OpenCode Chat** then **Explain with OpenCode** and no Fix; with the folder `src` added to the selection, **Explain** brings the chat back and sends `Explain what @src/sample.ts and @src/context-b.ts do.` with two chips and ONE notice counting the folder. **C7** the menu of an untitled document has no OpenCode entry (the `resourceScheme == file` guard), and **Explain** on a file outside the workspace folder raises the native warning "Only files inside the workspace folder can be added" and sends nothing. NOT measured: that a refused action leaves a CLOSED chat closed (the chat is open during it), a right-click on macOS or Linux (the menus may be native there), and the colours of VS Code's own menus | `26a-editor-menu` to `26i-untitled-menu` |
| 27 chat in editor tabs (#77) | writes `openVsCode.chatLocation: editor` into the profile (and `sidebar` back at the end) and judges the workbench DOM (tabs, groups, the Sessions tree, toasts, badge) and the webview of each tab. Matrix of 24 cells: **C1** the Sessions view (dark): the row of the session of the tab and NO welcome text, the New Session, Search Sessions… and Open Settings… title buttons, no chat in the side bar (the welcome of each empty state is step 29) (a webview floats over the side bar, so "in the side bar" is a chat iframe whose centre lies inside its box); **C2** the chat inside a tab renders with the theme kind and text contrast >= 4.5 and no CSP error, in the four themes at the width of a tab beside the code (541 px, measured) and in dark with the tab alone in the editor area (1082 px, measured); **C3** the tab reads the session title and its icon is the SVG that matches the theme (light for light and hc-light) with stroke contrast >= 3 against the tab background, four themes; **C4** a `LONG` turn of tab A ends while tab B is on screen, and back in A the reply is the 400 numbers once and in order; **C5** a click on A's row in the Sessions view, with B on screen, reveals A and adds no tab (and the tab has no Sessions button); **C6** New Session from the palette, from the title button of the Sessions view and with Ctrl+Alt+N inside a tab: a new empty tab each time, with the caret in its prompt; **C7** Insert at cursor and Add selection from a tab reach the last text editor (`src/sample.ts`, in the first group); **C8** a file link and the diff of "Changed files" open outside the chat's group; **C9** Explain from the editor menu with every chat tab hidden goes to the most recent tab, no tab added (on `src/other27.ts`: with `sample.ts` open in two groups the first editor wins, see `editorForMenu`); **C10** the title bar of the side bar Chat view has the Open Settings… button and no Restart Server button (it is in the overflow menu); both directions of the switch: `sidebar` to `editor` opens ONE tab with the side bar session beside the code, and `editor` to `sidebar` leaves the tabs open (one answers a new prompt) while the side bar chat answers its own; **C11** a permission request with every chat tab hidden raises a native toast and the badge of the Sessions view on the OpenCode icon, and the toast's "Open" link reveals the tab of that session with its card. (The old **C12**, Reload Window with no serializer, left this step when step 28 took over what a Reload does to the tabs.) **Where its times come from**: the `time` of the step in the final full run of E9-tab-requests, 30/10/2026 (48.2 s of 547.4 s in total; Windows 11, VS Code 1.144.0); no run of the step alone is a source. NOT measured: the colours of the welcome of the Sessions view (VS Code's own), the badge in the side bar chat mode, macOS and Linux, two tabs open in two different windows | `27a-launcher` to `27h-back-to-sidebar` |
| 28 chat tabs after Reload Window (#77, E2) | a REAL `Developer: Reload Window`, twice, judged in the workbench DOM and in each tab's webview. Montage in `editor` mode: `src/sample.ts` in the first group and, in the chat's group, B (answered), C (lazy, draft `draft28-C`), D (answered) and A (answered, draft `draft28-A`, active); D's session is deleted by "another client" while D is hidden (the fixture trigger `DELETE_TITLED:<needle>`, sent from A: a tab has no picker since E3), so D's document still believes it has it. Matrix of 16 cells: **R1** right after the reload the four labels read exactly as before (this does NOT tell the current `detachAll` from closing the panels when the extension deactivates: run once with the panels closed instead, `--steps 28` still read the same 4 tabs, 29/10/2026); **R2** A, the active tab, is deserialized at once with its title, its blocks, its draft, the dark theme and no webview error; **R3** the background tabs are not deserialized until opened (the chat iframe count before opening B is printed as data: 1), and B then shows title and conversation (2 cells); **R4** C comes back lazy, "Untitled session", with its draft; **R5** D shows the notice with the exact text "This session no longer exists. Your next prompt starts a new one." and "Untitled session", and keeps the draft `draft28-D` typed in it before its session was deleted; **R6** Focus Prompt from the editor puts the caret in A's prompt, and New Session opens in the chat's group (2 cells); **R7** a prompt typed in the restored B is answered (one more user message AND one more assistant block than before; the fake always replies "hello there", so a non-empty reply alone would pass with the old one); **R8** in `sidebar` mode, after a second Reload, A's tab is back and answers a prompt (same two counts as R7), and the side bar view shows its own session, not A's (2 cells); **R9** the notice of R5 has contrast >= 4.5 in the four themes at the width of a tab beside the code (541 px, measured: 9.14, 7.56, 21.00, 14.55) (4 cells); **R10** the second Reload keeps the number of chat tabs (5). Besides the cells: the host log shows 4 lines "chat tab restored (pane N)" and none "restore skipped", and a mark set in A's document survives hiding A (`retainContextWhenHidden` of a revived panel). Leaves `chatLocation` at `sidebar`, no editor open and `sample.ts` as it was. **Where its times come from**: the final full run of E9-tab-requests, 30/10/2026 (38.7 s of 547.4 s in total; Windows 11, VS Code 1.144.0); no run of the step alone is a source. NOT measured: macOS and Linux, a restored tab and the side bar view holding the SAME session (the side bar has its own here; only the Vitest case "does not hand the memory to the primary when another pane already shows that session" covers the memory side of it, and the Q3 branch that closes a restored tab because the side bar shows its session is run by no test), two windows, more than one group of chat tabs | `28a-before-reload` to `28f-sidebar-and-tab` |
| 29 native Sessions tree (#77, E3) | writes `openVsCode.chatLocation: editor` and judges the rows VS Code draws in the side bar (`.part.sidebar .monaco-list-row`) and the webview of each tab, against the fixture, with three invented triggers: `SEED_SESSIONS` (55 roots, the last five days old), `DELETE_TITLED:<needle>` and `WIPE_SESSIONS`. Matrix of 20 cells: **V1** the rows in the four themes and dark at 170 px: "Needs attention" first (N is asking while this is judged, and since E9-sessions-organize it is drawn there too, so the row of N appears twice and `find` takes the first copy; before that change "Today" was first) and "Today" after it, the description of three sessions (`Tab · time`, `Needs input · Running · Tab · time`, `Failed · Tab · time`) as the DOM holds it, whether each one is fully drawn, cut or hidden by the title (printed: with long titles the words are cut or hidden, and the state lives in the icon, the tooltip and the aria label, which the cell checks), the icon classes (`codicon-bell-dot`, `codicon-error`) and contrast >= 3 of those two icons against their row, measured on rows that are NOT selected or hovered (the tab of B is made active first and the cell asserts `selected` false; 5 cells; the lowest contrast of the drawn descriptions, opacity included, is printed as data, with a `warn` under 4.5); **V2** the inline Rename Session… and Delete Session on hover and on keyboard focus, dark and high contrast dark (2); **V3** the context menu lists Rename Session… then Delete Session (Open is not contributed); **V4** a folder with no sessions: "No sessions in this folder yet." with New Session and Open Extension Settings; **V5** the server down (a `CRASH` turn): "OpenCode is not running for this folder." with Open Chat and Show Logs, and Open Chat opens a tab with the guide or the error card; **B1** a click on a session without a tab opens one, and a click on one that has it reveals it (2); **B2** Rename on the row asks "New title for the session" with the current title and the row and the tab then read the new one; **B3** Delete on the row asks in the modal, the row leaves and the tab closes; **B4** Search Sessions… finds "Seed29 07" and opens it; **B5** Show more sessions loads the next page and the groups read Today, Yesterday, Previous 7 days, Older; **B6** the row reads Running and then Needs input during an `ASK_PERMISSION SLOW` turn and the badge is 1; **B7** the tab has no Sessions button and keeps New session, the side bar chat keeps it (2); **B8** the selection follows the active tab and a hidden side bar is not opened. NOT measured: macOS and Linux, "Loading sessions…" and the move across midnight (Vitest only), a real screen reader, other locales than the machine's, the tree with more than two pages. The step wipes every session of the fixture (V4) and leaves `chatLocation` at `sidebar`. Harness notes: the first click on a tab sometimes did not take (a hover of the command center drawn over the tab strip; `clickTabAndChat` removes the `.workbench-hover-container` nodes before each click, clicks the page of the chat first and prints the count of clicks), and a revealed tab is revealed a second time when its document is ready (the post-ready focus), which the host drops when another chat surface was revealed meanwhile (Vitest only: in the run that late reveal came before the second click, so B1 passes with or without that drop), so B1 clicks the second row with no pause | `29a-tree-needs-input` to `29j-offline` |
| 30 requests of the chat tabs (#77, E4) | `editor` mode with tabs A and B, judged in the workbench DOM (toasts, badge, tabs, groups, the Sessions tree), the webview of each tab and the host log (`attention: notified`, `closed … (visible)`). Cells: **D1** B asks (`ASK_PERMISSION SLOW`) while A is in front: a native notification titled `OpenCode · <B's title>: …`, badge 1, B's row reads "Needs input", A has no permission card; **D2** "Open chat" brings B forward with its card focused and the notification gone; **D3** control, the tab in front asks: its card, no notification after 3 s; **D4** two groups side by side (View: Move Editor into Right Group), the visible tab that is not the active editor asks: the notification is raised and, 3 s later, it is still there, the editor in front is still the other tab and `closed … (visible)` was not logged (the request dock does not focus a card in a document without focus: before that it closed within 1 s); **D5** `sidebar` mode with the side bar chat visible and tabs left over: the card is in the side bar chat, no notification. Not covered: a subagent that asks (the fixture has none), macOS, Linux | `30a-request-of-hidden-tab` to `30e-sidebar-mode` |
| 31 the default is `editor` (#77, E5) | the profile of the run carries `openVsCode.chatLocation: sidebar` (the baseline of steps 0-26), so this step takes the key OUT of the live profile, the way a user who deletes the setting does. Cells: **D1** removing the key opens ONE tab with the side bar session beside the code (`src/sample.ts` is open in another group) and the side bar holds no chat; **D2** the side bar shows the Sessions view with the row of that session, no welcome text and no chat; **D3** the Settings editor (`@ext:sergwei.open-vs-code`) shows Chat Location as `editor` and not modified, with a control after D5: once `sidebar` is written the same row reads `sidebar` and modified (the row is printed as data; its selectors, `select`, `.is-configured` and `.setting-item-modified-indicator`, were observed in VS Code 1.144.0 on Windows 11, 30/10/2026: `select` is there, `.is-configured` is false and the indicator shows once `sidebar` is written; other versions are not checked); **D4** New Session from the title button of the Sessions view opens a new empty tab with the caret in its prompt; **D5** writing `sidebar` brings the Chat view back to the side bar and the tabs stay open. Dark only: the surfaces are the ones steps 27 and 29 already measure in four themes. The first activation of a fresh install is D0 of step 25. Leaves `chatLocation` at `sidebar` and no editor open. In VS Code 1.144.0 the Chat Location row never gets `is-configured`; the modified signal is the visible `.setting-item-modified-indicator` (the control shows it after D5), so D3 reads either. **Where its times come from**: the final full run of E9-default-editor, 30/10/2026 (13.8 s of 553.4 s in total; Windows 11, VS Code 1.144.0). NOT measured: macOS, Linux | `31a-default-tab` to `31f-back-to-sidebar` |
| 33 chat commands (#125) | A 300 px side bar, judged in the webview DOM, the host log and the four themes. Cells: **F1** a user message of 14 lines is folded behind a "Show more" button (inside the view, `aria-expanded` false, `aria-controls` pointing at the text, the text shorter than its full height, no `style` attribute, button contrast >= 4.5) in the four themes; **F2** (dark) Shift+Tab from the prompt box reaches the button, Enter unfolds it ("Show less", `aria-expanded` true, taller) and folds it again, and a short message has no button; **K1** `/compact` chosen in the "/" menu with the real mouse and sent with Enter ends in ONE "Conversation compacted" line, the host logs `compaction requested for ses_`, the context part of the usage line is gone and the line has contrast >= 4.5 in the four themes; **K2** a session whose first message contains `KEEP_ALL` (the fixture then has "nothing to compact") shows "Compaction failed: Nothing to compact yet" with a solid warning border (>= 1 px: the CSS says 2px and the light theme computes 1.6px) and text contrast >= 4.5 in the four themes; **R1** (dark) `/init FAIL` fails and Retry runs the command again: a second `command accepted /init for ses_` and no `prompt accepted`. Not covered here: the transient "Compacting" activity (the fixture finishes in about 60 ms; it is in Vitest), a real server's compaction, macOS, Linux. The server is the SYNTHETIC one, whose compaction route is invented from the types | `33-fold-<theme>`, `33-compacted-<theme>`, `33-failed-<theme>` |
| 34 organize the Sessions tree (E9-sessions-organize) | `editor` mode, judged in the DOM of the workbench (`.part.sidebar .monaco-list-row`, with `aria-level` for the nesting) with REAL mouse and keyboard, against the fixture (SYNTHETIC: four sessions made in the side bar, `COSTLY` for the cost of the tooltip, and one that asks with `ASK_PERMISSION SLOW`). Matrix of 24 cells, in the order the step runs them: **B1** New Folder… from the palette types a name and the folder shows first-level, before the date groups, with its icon and 0 sessions; **V4** the folder menu lists New Subfolder…, Rename Folder…, Delete Folder; **B12** New Subfolder… creates a folder inside it and a real mouse drag of a folder onto another nests it (two lines, menu half and drag half); **B11** Rename Folder… opens with the current name; **B2** Move to Folder… lists No Folder, the folders by path and New Folder…, and the chosen folder takes the session out of Today; **V6** the tooltip (hover) shows `Cost:`, `Tokens:` and `Folder:`; **V3** the menu of a session reads Pin, Move to Folder…, Archive, Rename Session…, Delete Session in that order, and after Pin it offers Unpin and not Pin (VS Code evaluates the look-ahead `when` of Pin and Archive); **B4** Pin, Unpin, Pin; **B5** Archive (folded section, the folder left empty) and Unarchive (back to its folder); **B3** a real mouse drag of a row onto a folder; **B6** Delete Folder asks in the modal and its session returns to Today while the fixture's state file still holds the same number of sessions; **B7** a session that runs and asks enters Needs attention (and stays in Today) and leaves it when the turn ends; **V1** the tree with every section in order (Needs attention, Pinned, the folder, Today, Archived), each with icon and count, drawn whole inside the bar: light, dark, hc-dark, hc-light at 300 px and dark at 170 px (5 cells); **B8** the Running filter and the Open in a tab filter keep only the session that matches; **V2** with a filter on the view draws "Filtered: Running" and the Clear Filters button, without one neither (dark and hc-dark, 2 cells); **V5** a filter with no result shows the welcome "No sessions match the filters." with a Clear Filters button that works; **B9** a real Reload Window keeps the folders, the pin and the archive; **B10** Search Sessions… finds the archived session and its description says Archived; **B13** in `sidebar` mode the palette offers none of the Folder, Pin, Archive or Filter commands (and in `editor` mode it offers New Folder…). If a mouse drag does not reach the tree (B3, B12), the step prints `warn UNVERIFIED B3` (or B12) and never an `ok`; in the run of 1/11/2026 (Windows 11, VS Code 1.144.0) both drags arrived. Harness notes: the description of a view alone in its container is NOT drawn, so the host also writes the filter as the view's message line and V2 judges that line; a click on a context menu item while the menu still fades in did not run the command (`menuSettled`); the input box is reused, so its message and value are read only when the message is the asked one (`inputPrompt`). The step leaves `chatLocation` at `sidebar`, no editor open and the dark theme; the folders it made stay in the workspaceState of the test profile. NOT measured: macOS, Linux, a drag of several rows, `reveal` into a folded folder | `34a-folder-menu` to `34l-search-archived` |
| 35 OpenCode Settings tab: providers and MCP (E10-config-views, #128) | Opens the tab with the palette (`OpenCode: Open Settings…`), finds its webview by the `open-vs-code-surface=settings` meta through its own CDP connection (SYNTHETIC fixture: 8 integrations (7 providers plus the `mcp_` row of linear, which Providers hides), 4 MCP servers) and judges it at three widths, made by dragging the sash of the side bar (the iframe of the tab measured 1080, 620 and 300 px in the run of 1/11/2026) and in the four themes, with the contrast of every text over the EDITOR background (`measureText` with `__base`), no sideways overflow and no `style` value. Cells: **V1** Providers (since issue #186: Connected as compact rows, Anthropic with "API key" and Disconnect and Google Vertex with "Managed by GOOGLE_APPLICATION_CREDENTIALS" and no button, each with its monogram and Connected pill, and "+ Add provider" with its picker closed; the picker lists the other providers and typing `azu` leaves one row, Escape closes it and returns the focus to the button), **V2** (the MCP rows in three widths and four themes) moved to step 52 when the tab gained actions, **V3** (the 380 px column of the old tab) was removed with that column: the layout cells are step 46, **V4** a prompt with `MCPFLIP` flips `broken` from failed (its row offers Retry and shows the one-line error) to connected (Disconnect, no error, a "1 resource" summary that holds `status.md`) in the SAME document (an expando on `window` survives), **V5** with `CRASH the server now` the tab says the server is not available and offers Restart server (620 and 300 px, dark and high contrast light), and the button brings the providers back. NOT observed: the "Loading…" and "Reading the MCP servers…" lines (transient; jsdom only), macOS, Linux | `35a-providers-*` to `35f-down-*` |
| 36 OpenCode Settings tab: sign-in, remove and secrecy (E10-config-views, #128) | The same tab, with REAL dialogs of VS Code (nothing is pre-answered, `OPEN_VS_CODE_VISUAL_FAKE` only stands in for the browser: the fake's approval page; the Copilot page does not approve, so its attempt stays waiting). Cells: **V6** the GitHub Copilot card (deploymentType select by keyboard, the Enterprise URL appears only for Enterprise; contrast in four themes at 620 and 300 px), **V7** `Enter API key…` opens a native InputBox with `type=password` and the focus (the webview holds no password input; the fake key is typed and Enter connects Azure), **W1** Cancel in the card closes that InputBox, **F2** Escape in the box closes it, Azure goes back to Add a provider and its card has the focus with the webview document focused (it polls up to 3 s), **P1** (issue #186) the picker of "+ Add provider" open over the Copilot form at 620 and 300 px in four themes (the list and its rows inside the document, contrast of the button, the box and a plain and the highlighted option), **F1** the same after Enter in the box connects Azure (the row becomes a compact connected row, rebuilt, and the focus has to come back to it); both print a `  focus trace F2:` / `  focus trace F1:` line (not a check) with the webview's focus trace and put `parked` in the check JSON (#151), **V9** Disconnect (it was Remove) opens a modal `.monaco-dialog-box`, Escape keeps the credential and the second try removes it, **V8** the waiting card (instructions with the code, Copy code, Cancel) and the notification (instructions, a Copy code link, Cancel), Copy code from both (the clipboard is saved and restored), Cancel from both, the card in four themes at 620 and 300 px, then OpenAI connects, **W2** the focus ends on the card, **K1-K3** a `code` login on FakeCo with the native box not pre-answered (K1: the notification says "Paste the code shown on the page" with no Copy link, and the box is titled "Code for FakeCo", not a password input, with the focus; K2: Cancel in the card closes the box; K3: typing `FAKE-CODE` and Enter connects FakeCo), **Copy link** FakeCo's second method has a link with `%2B`, `%3D` and `%26` in its query, so the host does not open it (the log says `opened: false, link kept for Copy link`), the notification carries the exact notice "This sign-in link would change if opened from VS Code. Copy it and open it in your browser." and a Copy link link, and pressing it puts the link on the clipboard intact (the clipboard is saved and restored; a standing toast of VS Code is cleared first, because it covered the lower buttons of the card), **V10** the fake key is in no webview document (it opens a CDP connection to each webview; a control marker typed in the search box proves the scan reads inputs), nor in the `outerHTML` of the workbench (the values of its inputs are not read), `OpenCode.log` (which does say `provider connected: azure (key)`), the fixture's state file or the consoles, and finally **Reload Window** with the tab open: the tab does not come back (no blank tab). NOT observed: the real browser, a real provider, hiding the tab, macOS, Linux | `36a-copilot-enterprise` to `36m-fakeco-connected`, and `36k-after-reload` |
| 38 mods: band, "/" entry, toast and palette (E10-mods, phase 3) | The `hello-station` fixture mod, installed into the run's EMPTY mods root (`OPEN_VS_CODE_MODS_HOME`, `<work dir>/mods-home`) by the step itself and removed at its end, so no other step sees a band. Cells: **M0** the root is the seeded one and starts empty; **M1** "OpenCode: Reload Mods" loads it (`mod hello-station loaded` in `OpenCode.log`); **M2** after a turn the band appears outside the log, its `<b>` and `<i>` are printed as text, the tooltip is a `title` and the button is named "Run hello (Hello Station)"; **M3** the band in the four themes at 300 and 900 px: inside the view and the band, no overlap, no cut text, above the composer, no sideways scroll, no `style` attribute, contrast >= 4.5 of name, text and button; **M4** typing `/hel` lists `/hello-station:hello` with its description next to the project `/hello` (300 px, dark); **M5** `/hello-station:hello Ana` runs the command in its Worker (sentinel file with the arguments), sends no prompt and starts no turn, and shows a native toast whose text is `<mod>: <message>` with no `[ ] ( )` and no link; **M6** the band button runs it with no arguments; **M7** "OpenCode: Run Mod Command…" lists it; **M8** removing the mod and reloading takes the band away; **M9** (#169, run before M8's cleanup) `/hello-station:compose` makes the mod call `station.chat.compose({ text, send: true })` once: **M9a** the text lands in the prompt box, **M9b** no user message, no turn, no Stop button, no alert, **M9d** the "OpenCode Mods" log file holds exactly one `chat.compose: "send" no longer exists` line for `[hello-station]` (the cell FAILS if that file is not found) and `OpenCode.log` says `mod hello-station composed a prompt` (no frequency cap by decision, so there is no M9c); no CSP violation. NOT measured: macOS, Linux, a band with `warning` or `error` severity in a real window, a toast with a click on its button | `38-band-300-dark`, `38-band-wide-dark`, `38-slash-300-dark`, `38-toast`, `38-palette` (and the band in every theme with `--all-themes`) |
| 39 mods: panel beside the chat (E10-mods, phase 4) | The same `hello-station` fixture, installed and removed by the step like in 38; its command `hello-station:panel` opens `panel.{html,js,css}` in a WebviewPanel built by the host. Cells: **P0** the mod loads; **P1** the tab "Hello Station panel" opens in the editor area to the right of the side bar chat (with the active group empty VS Code reuses it instead of splitting: one group) and the chat stays visible; **P2** the round trip: the page loads and the mod answers `pong 0 from mod`, a click on the button gives `pong 1 from mod`; **P3** no CSP report from the page by itself, and when the step attempts a `fetch` to another origin and an inline `<script>` both are blocked and reported; **P4** in the four themes the page background, text and button equal `--vscode-editor-background`, `--vscode-editor-foreground` and `--vscode-button-background` (resolved by a probe element), no `style` attribute in the body, contrast >= 4.5 of title, text and button, and the background differs between themes; **P5** a middle click closes the tab and the mod hears `onDidClose` (sentinel `panel.closed`); **P6** Reload Mods closes an open panel; no CSP violation; **P7** a junction inside the mod folder that points outside (set up by the step, removed in its `finally`): an `<img>` of a file through it is served to the page on VS Code before 1.146.0 and refused from 1.146.0 on (microsoft/vscode#346026), while the control inside the folder loads on both; the version is the `vscode <version>` line printed at the start (read from the `package.json` next to the executable), and an unreadable one is a FAIL (it fixes what VS Code does and what `docs/mods.md` says; Windows only: test:visual runs only on Windows, CI included); **P8** a hidden button makes the page send ten messages over 1 MB and the mods log gets 1 or 2 "dropped a panel message" lines, not ten. NOT measured: 300 px (a panel is an editor tab, not the side bar), a split of two groups, a hidden tab receiving a message, macOS, Linux | `39-panel-dark` (and the panel in every theme with `--all-themes`) |
| 41 mods: the "/" menu without a server (E10-mods-slash-menu, #155) | The `hello-station` fixture installed by the step, `openVsCode.autoStart: false` and ONE Reload Window, so the chat is `not-started` with no catalog (restored, with Start pressed, at the end). Cells: **S0** the log says "server not started" and the mod loaded; **S1** the "/" button has no `aria-disabled`, a real click opens a menu with `/hello-station:hello` active and without the project `/hello` (proof there is no catalog), inside the view at 300 px, Dark Modern; **S2** typing `/hel` lists it in the popup; **S3** Send is enabled with `/hello-station:hello Bea` typed, a real click runs it (sentinel `args=Bea`) and two seconds later the chat is still `not-started`, the log has no "starting the server for" and no user message appeared; no CSP violation. NOT measured: the `starting` and `reconnecting` states (jsdom only), the four themes (no style changed), macOS, Linux | `41-slash-not-started` |
| 43 request dock tabs (E3-request-tabs) | Three requests pending at once in the side bar chat (session A and B ask for a permission, C asks a question), so they share ONE box with a tab each. **R1** one request: no tab list, one box, its card has the focus; **R2** two: tabs in arrival order, the new one active with its card focused, one panel visible, the hidden panel of the first still names its session with "Open session"; **R3** three: "3 of 3", the question active and focused inside the visible panel (the focus lands on a card that is no longer `hidden`); **R4** the real keyboard: Shift+Tab reaches the active tab, ArrowLeft, Home, End and the wrap of ArrowRight move and activate, Escape goes to the prompt; **R5** a real mouse click activates a tab; **R6** a ticked option survives leaving the tab; **R7** resolving: the tab in the place of the answered one takes over ("2 of 2"), the focus goes to the prompt, one request left has no tab row and its result line sits under the box, none left prints two "Allowed once: Read .env" lines and no `role=alert`; **R8** at 300 px, End on the real keyboard brings the last tab into the scrolled list by itself (Home puts it out of view first, so the scroll is not already there). Matrix (3 requests pending, 12 cells: 300 px, wide, compact x four themes): **M1** the box does not overflow sideways (the tab list may scroll on its own), **M2** the counter is whole and inside the box, **M3** every label is whole (no ellipsis) and its tab visible or reachable by scrolling the list, **M4** contrast >= 4.5 of the active label, an inactive one and the counter, **M5** the underline of the active tab >= 3:1 against the box and unlike an inactive tab's, **M6** no `style` attribute. SYNTHETIC fixture. NOT measured: a screen reader, macOS, Linux | `43a-one`, `43b-two`, `43c-three`, `43d-resolved`, `43-<width>-<theme>` |
| 44 work mode pill (E3-work-mode) | The Manual / Auto pill left of Send. Behaviour (dark, 300 px): the pill reads Manual and is named "Work mode: Manual"; the menu has two `menuitemradio` with their descriptions and Manual is checked; Escape closes it and returns the focus to the pill; the Auto item is chosen with the real mouse; an `edit` permission (`ASK_PERMISSION ASK_EDIT`) with the view hidden raises no toast and no badge, shows no card and leaves "Allowed automatically · Edit src/sample.ts" in the history; a `.env` read (`ASK_PERMISSION`) in Auto still shows its card; back in Manual the edit shows its card; Escape on the open menu does not stop a `SLOW` turn; Shift+Tab from the prompt moves the focus to an element before it; Tab reaches the pill before Send. Matrix of 20 cells, component x width x theme (all four themes each): Manual pill at 300 px, Auto pill at 300 px, wide (900 px) and under 200 px (icon only), and the open menu at 300 px; a pill cell checks the rect inside `.prompt-actions`, no sideways overflow, Send at the right edge, text contrast >= 4.5 and icon contrast >= 3 against the pill, and the menu cell the items inside the view with label and description >= 4.5. The first design, a bolt in `--vscode-editorWarning-foreground`, measured 2.47:1 in Default Light Modern and was replaced by a warning border. NOT measured: the text of the descriptions in Spanish (no step runs in another language), macOS, Linux, a screen reader | `44-manual-300-<theme>`, `44-auto-<300|wide|compact>-<theme>`, `44-menu-300-<theme>`, `44-auto-approved-edit` |
| 45 mods popover (E10-mod-toggles, #181) | The mods button and its popover with one switch per mod. The step installs `hello-station` (band and panel), `quiet` (counts in memory), `throws` (a failed row) and a folder with no `mod.json` (a skipped row), runs Reload Mods and removes them in its `finally`, turning back on what it switched off. Behaviour (dark, 300 px, real mouse and keyboard): the button is named "Mods: 2 active" with an `aria-hidden` badge; a click opens the popover with the focus on the first switch; the failed row shows its error and keeps its switch on; the footer says the choice is saved for this workspace; Space on `quiet` turns only it off (hello-station keeps its band and its open panel tab and gets no new `mod hello-station loaded` line), Space again starts it (`mod quiet loaded` +1); the real mouse on the hello-station switch removes its band, its tab and its `/` entries while `/quiet:count` goes from 1 to 2 (the Worker was not restarted); **Reload Window** keeps hello-station off (the memento of the workspace, which the integration suite keeps in memory) and quiet starts again; Escape closes and returns the focus to the button, also with a `SLOW` turn running, which it does not stop; with `openVsCode.mods.enabled` off the switches are `aria-disabled`, the popover says the mods are off and offers "Open Settings"; "Open folder" is present and focusable but NOT pressed (it would open the system file manager). Matrix of 72 cells, component x width x theme: button with badge, header with link and footer, row with the switch on, row with the switch off, failed row, skipped row; wide (900 px), 300 px and under 200 px (the side bar bottoms out at 170 px); the four themes. Each cell: inside the view, no sideways overflow, text whole (no clipping), text contrast >= 4.5 and icon, switch edge and thumb >= 3. The off switch first used `--vscode-checkbox-border` and measured 1.57:1 in Default Light Modern. NOT measured: macOS, Linux, a window with no folder or a multi-root workspace (Vitest and code reading only), a screen reader, pressing "Open folder". When the popover is closed before the Tab or an Escape (the window blur closes it) the step prints `mods popover was closed before <context>: chat hasFocus …, workbench hasFocus … (system focus)` and reopens it once only when the chat document or the window lost the focus (with the focus intact it prints "focus intact, not reopening" and the check judges); `openByMouse` waits up to 3 s for the workbench to hold the system focus and prints a line when it does not. Printed lines, not checks: the existing checks stay the verdict (issue #210) | `45-popover-open`, `45-after-reload`, `45-popover-<wide\|300\|under-200>-<theme>`, `45-mods-off` |
| 46 settings header, navigation and search (E10-settings-redesign, #186) | The frame of the redesigned Settings tab. A first visit opens General with the Server card marked. Cells at four widths (1080, 660, 520 and 300 px, made by dragging the side bar, which only approximates them: each cell expects what the container queries give for the width the root REALLY has and prints it) in the four themes: **H1** the title, the search and the four cards (Server, Providers, Default model, MCP servers) in 1, 2 or 4 rows by width, every card text inside its card, contrast >= 4.5 of each text over the editor background, no sideways overflow, no `style`; **H2** the navigation (a column beside the content from 600 px, a strip that scrolls above it below, the open tab inside it), the seven sections, the numbers (Providers = connected rows, MCP = servers that failed or need sign-in), and the open tab takes the keyboard focus and draws an outline (dark); a card opens its section and is the one marked; **S1** the search list for the text `e` at 1080 and 300 px in four themes (2 to 20 jumps, inside the document, every row inside the list, `aria-expanded` and an active option, contrast of the box, a plain and the highlighted option and their details). NOT observed: a screen reader, macOS, Linux, the strip scrolling by the mouse wheel | `46a-header-<width>`, `46b-search-<width>` |
| 47 settings Models and General (E10-settings-redesign, #186) | Models: the select lists None and the models of the fixture in optgroups, the row of opencode shows Big Pickle and the small-model line is there (**M1**); the select is focused through its label and changed by ArrowDown (script fallback, printed as UNVERIFIED), which writes `openVsCode.defaultModel` in the USER settings file and the select follows the state; the setting is then removed, a workspace `.vscode/settings.json` with another model shows the workspace hint with its button, and **M2** measures the select, the row of opencode and the hint at 1080 and 300 px in four themes (inside the document, contrast >= 4.5). General: **G1** "Needs attention" lists the MCP servers that failed (`broken`, unless an earlier MCPFLIP flipped it) and that need sign-in (`linear`), the server facts, the chat location select and the automatic start switch (PR3 of #186), at 1080 and 300 px in four themes; pressing the sign-in item opens MCP servers and focuses the card of `linear`. The step removes what it wrote (user setting, workspace file and folder if it created them). NOT observed: that the chat proposes the chosen model (`fake-server` case "sets the default model from the Settings tab and the chat proposes it" reads the log), macOS, Linux | `47a-model-chosen`, `47b-models-<width>`, `47c-general-<width>` |
| 48 settings Mods, Work mode and Advanced (E10-settings-redesign, #186) | The three sections WITHOUT data, at 300 px in four themes (**L1**; no mod fixture is installed, so Mods is empty): Mods has three buttons (Reload mods, Open folder, Open setting), Work mode has text and one button (Open chat), Advanced has eight (executable path, external server URL, Set and Forget password, Manage permissions, Forget decision, Show logs, Open settings); every row inside the document, contrast >= 4.5 of the titles, hints and buttons, no sideways overflow, no `style`. The buttons are NOT pressed (they open the Settings editor or the log and take the focus away). | `48-<section>-300` |
| 53 settings General, Mods, Work mode and Advanced with data (E10-settings-sections, #186 PR3) | Installs the mods `quiet` and `throws` and a folder with no `mod.json`, runs Reload Mods and gives the workspace a `chatLocation` equal to the effective one (so the override hint shows without moving the chat). Matrix at 1080, 660 and 300 px in four themes: **L1** General (the select, the switch, the workspace hint), **L2** Mods (two rows, the failed one with its error, the skipped folder, the footer, Reload mods and Open folder), **L3** Work mode (text and Open chat), **L4** Advanced (seven rows, eight buttons); each cell checks the exact number of controls, inside the document, no sideways overflow, no `style`, text contrast >= 4.5 and switch edge and thumb contrast >= 3; **L5** the badge of Mods in the navigation (1080 vertical, 300 strip). Behaviour at 660 px, dark, real mouse: **B1** the switch of `quiet` off and on (host log line and badge), **B2** the switch of the automatic start writes `openVsCode.autoStart` in the USER settings and follows the state, **B3** "Forget password" raises the toast "there was no stored server password", **B4** the failed mod in "Needs attention" jumps to its row with the focus, **B5** with `openVsCode.mods.enabled` off the note shows and the switches are `aria-disabled`. NOT pressed: Open folder, Manage permissions, Forget decision, Open chat. The step removes what it wrote (fixtures, skipped folder, user settings, workspace file) and reloads the mods. NOT run when this was written | `53-general-<width>`, `53-mods-<width>`, `53-quiet-switched`, `53-mods-off` |
| 49 native Changes and Usage views (E9-sidebar-home, #187) | Printed `ok` for every check in the last full run of the final tree of E9-sidebar-home, which passed every check, and in `--steps 29,34,49,50` (08/11/2026). With `chatLocation` `editor` and no chat tab open: U1 the "Changes of the sessions" and "Usage (all projects)" panes sit in the container, start collapsed, the title of the second says "all projects" and the fixture got no stats request (its stderr line `{"fake":"stats"` in `OpenCode.log` is the counter); C1 expanding Changes lists the session of an `EDIT_FILES` turn folded and with no description, expanding the session reads its four files ("4 files · +a −d", `src/sample.ts` "+1 −1"), C2 the descriptions are drawn whole at 300 px in Default Dark Modern with the diff-modified icon, C3 a click on `src/sample.ts` of that session (no tab shows it) opens a diff editor titled "src/sample.ts (OpenCode session)" with its left side served; U2 expanding Usage makes exactly two stats requests, Today shows a cost and a model row the COSTLY cost, U3 their descriptions are drawn at 300 px; U4 with Usage collapsed a finished turn makes no request over an 11.5 s window (a view that believed it was visible would refresh after 10 s) and expanding it again reads once more. U5 the same session and Today descriptions are drawn whole in the four themes at 300 px. NOT covered: the "free" model row (unit tests only), 170 px (VS Code hides the description there), a real window with a screen reader | `49a-changes`, `49b-changes-diff`, `49c-usage`, `49-themes-<theme>` |
| 50 quick start home view (E9-sidebar-home, #187; model pill and server pill of E9-home-model-picker, #223; toolbar of E9-sidebar-top-actions) | Toolbar of E9-sidebar-top-actions (`.home-toolbar` with "New session" and the gear, at the very top of the side bar): O1 the Quick start pane is the first of the side bar, above Sessions (exact pane names), T0 the toolbar is the first child of the document, before the box, with the buttons "New session" and "OpenCode settings" and its top at 0, T1 a click on New session opens exactly one chat tab and sends no prompt, T2 a click on the gear opens exactly one OpenCode Settings tab, T3 at 170 px with the waiting row listed and the document scrolled to the end the toolbar is still at the top (a warning, not judged, if it does not scroll), the toolbar cells of M1 (the toolbar and both buttons whole inside the view in 4 themes x 2 widths, contrast of "New session" >= 4.5), N2 at 300 px the text of New session is on one line, and N1 at 170 px only the plus icon shows (one line, text clipped, accessible name and `title` kept; Dark only). They printed `ok` in `--steps 29,34,49,50` (Windows 11, VS Code 1.147.0, 19/11/2026, "all visual checks passed", PARTIAL run: the `visual` check of the PR is the full one); T3 printed `ok` only in that run. In `--steps 50` alone (same day, "all visual checks passed") the others printed `ok` and T3 printed the warning "T3 not judged: the Quick start document does not scroll". NOT covered: the contrast of the gear glyph, a screen reader, N1/N2 with the Spanish label (longer, not measured). Provenance of the rest in two parts. The checks of #187 (the box, the Manual pill, M2-M4, B1, F2-F7, L1) printed `ok` in the last full run of the final tree of E9-sidebar-home, which passed every check, and in `--steps 29,34,49,50` (08/11/2026; the running row uses a `SLOWER` prompt, about 20 s, so it outlasts the 8-cell matrix). The checks of #223 (H0 with no server pill and the model pill first with its chevron, P1, M1 with the chosen model, F1 with the model and `data-chosen`, F8 with the MCP pill only) printed `ok` in two runs of `--steps 43,50,51` on the final tree of the fix round of E9-home-model-picker (Windows 11, VS Code 1.146.0, 12/11/2026, "all visual checks passed", PARTIAL runs: no full run has seen them, the `visual` check of the PR will). With `chatLocation` `editor`, in the real Quick start webview (a CDP target whose document says surface `home`): H0 the box with its placeholder, NO server pill while connected, the model pill first with its chevron, the Manual pill and "Nothing running"; P1 (issue #223) the model pill opens the native picker "Model for the next conversation" listing both models, Escape leaves the pill as it was, and typing the other model name plus Enter puts it in the pill with `data-chosen="true"` and opens no Settings tab; matrices M1-M4 at 170 and 300 px in the four themes (idle: box, pills including the chosen model with its chevron, empty state; the strip with an MCP pill in error after an MCPFLIP turn; a SLOW running row with its title, clock and Stop; an ASK_PERMISSION waiting row with Reply) judging each component whole inside the view, no sideways overflow, no `style` attribute and contrast >= 4.5; B1 Shift+Enter breaks the line, Enter on an empty box sends nothing and the focused box has a visible ring; F1 Enter opens exactly ONE new tab with one accepted prompt and clears the box, the conversation is created with the model chosen in the picker (`model selected opencode/<id> for ses_…`) and the pill keeps `data-chosen="true"` afterwards; F2 the MCP pill; F3 Auto in the strip logs `work mode auto for ses_…` and lists the SLOW run; F4 Stop makes the row leave and the turn finish interrupted with the "from the side bar" line; F5-F7 the permission request is listed under "Waiting for you", Reply puts its conversation in a tab with the permission card focused (not a button) and Stop ends it; F8 the MCP pill opens the OpenCode Settings tab once (the model pill no longer does); L1 with `chatLocation` `sidebar` the Quick start pane is gone and with `editor` it is back. NOT covered: the contrast of the placeholder text, a real window with a screen reader, the `free` look at 170 px, where the focus lands after the model picker closes (no check reads `document.activeElement`), and the server pill in `starting`, `reconnecting`, `not-started` and `unavailable` inside the Quick start (only jsdom, `HomeApp.test.tsx`). F7 adds a check that the host asked the server to interrupt the waiting turn ("abort requested for … (interrupted: true) from the side bar"); if no host line about the Stop shows up in 5 s the click is repeated once, and a failure prints the OpenCode.log lines about aborts, refusals and finished turns (the CI artifact carries no OpenCode.log). A turn left running is stopped before the step ends (`step 50 cleanup:` line), so step 51 does not wait 60 s for it (issue #210) | `50a-home-idle`, `50p-home-model-picker`, `50b-home-mcp`, `50c-home-running`, `50d-home-waiting`, `50e-home-reply`, `50-<component>-<width>-<theme>` |
| 51 subagent monitor (E2-subagent-monitor, #189) | The strip above the composer and the live cards of a `CREW` turn (A "Walk the repository" works through nine tools, B "Ask before reading" waits on a permission, C "Fail on purpose" fails at once). Behaviour (dark, 300 px, real mouse): the bar header is one string ("Subagents · 2 · 1 working · 1 waiting for your answer") and lists A and B with their Stop and, only on B, Answer; the data arriving leaves the focus in the prompt box; the elapsed time of A grows between two reads 2 s apart and its current tool changes; the live cards show Stop, Open and 1 to 3 latest tools; Answer moves the focus into the permission card of B; Stop on the row of A takes only A out ("Stopped"), B keeps waiting and C reads "Failed"; allowing B ends the turn, the bar goes and the cards fold into Finished, Stopped and Failed; Open shows the child and the crumb returns; in a second round "Stop all" empties the bar and the parent turn ends by itself. Matrix of 16 cells (bar open, B waiting, A stopped): 150, 300 and 900 px in the side bar and a chat tab of the editor (a third CREW; the step sets `chatLocation` to `editor` and back to `sidebar`), x four themes, each with no sideways overflow, nothing outside the document, no `style` and text contrast >= 4.5 (toggle, task, state, row buttons, Stop all, live state and Stop, folded result). A folded card draws no tool status word beside its summary ("done", "failed"; decision of Sergio, so a stopped child no longer reads "failed · Stopped"). Child B has a cost in the fake (`COSTLY`), so after the turn ends its folded card must read "Finished · N tools · cost", measured at 300 px in four themes (inside the document, no sideways overflow, no `style`, title and summary contrast >= 4.5) and in a chat tab in dark. The elapsed time of a child that was already running when the session was opened (a resync with no event of it) is not shown until its next event: decided, there is no fallback. NOT covered: macOS, Linux, a screen reader. | `51a-bar-live`, `51-monitor-<narrow\|300\|wide>`, `51-monitor-tab`, `51b-cards-folded`, `51c-folded-300`, `51c-folded-tab` |
| 54 chat panel tabs: queue, steer and turn activity (E2-chat-panel-tabs, #188) | The row of tabs Chat · Changes · Session, the composer that stays open during a turn, the queue chips and the activity footer, with the real keyboard and mouse against the SYNTHETIC inbox of the fixture (a real opencode was not observed queueing or steering). **T1** the three tabs, only Chat selected and in the Tab order; ArrowRight, End, ArrowRight (wraps), ArrowLeft (wraps) and Home select AND focus the right tab, one selected at a time; no "working" badge while idle. **T4** on a `TOOLS SLOW` turn the footer reads a verb and a path ("Reading src/sample.ts") and "Step 1", the Chat tab shows the "working" badge, there is exactly ONE Stop and it is in the footer, not in the composer, the m:ss clock advances, no `style` attribute. **T2** during the turn the main button reads "Queue" and the placeholder names Ctrl+Enter; Enter puts a chip `Queued: "queued one"` with Steer now, Edit and Remove from queue and an empty box; Edit cancels it and gives the text back; queuing again and the remove button leave the queue empty and, after a 1 s negative window, the removed prompt is never delivered; a second prompt waits (not in the conversation while the turn runs), then joins it when the turn ends and its chip goes. **T3** on a `SLOWER` turn Steer now and Ctrl+Enter each deliver their prompt into the turn that is still running (one Stop in the page at that moment) and VS Code does not take the key; the Stop of the footer ends the turn and the button reads Send again. NOT covered: Escape stopping the turn (Vitest), the delivery order with several prompts queued on a real server, macOS (Cmd+Enter), Linux, a screen reader | `54a-activity`, `54b-queued-chip` |
| 55 chat panel tabs: Changes and Session (E2-chat-panel-tabs, #188) | The Changes and Session tabs and the pieces of Chat that depend on width and theme, judged in the DOM and, for the meter, in the pixels. Cells: **S2** with no session, Add, the field and both exports are `aria-disabled` and a line says why; Enter pins an instruction and the list shows it once the host read it back, a second one joins in order, the remove button deletes only the first (the fixture's routes `PUT` and `DELETE` run: the list is built from what the host lists, not optimistically). **W1/C2/C3** at 300 px on a `SLOWER` turn: tabs, chip, footer and buttons fit the document, the long chip text ends in an ellipsis, the Queue button is whole and the "working" badge shows; the text contrast of the chip and its buttons, the footer, the active and inactive tab, the badge and the Queue button is >= 4.5 in the four themes. **S3** after a `SUBAGENT EDIT_FILES COSTLY NEAR_FULL` turn (86 % of the window, INVENTED trigger): on the CHAT tab the context line is at the high level and has a visible Compact (criterion 7 of the issue); in Session the `<meter>` holds 172000 of 200000 with `high` at 160000, the box is at the high level and Compact is available; Compact from the line of the Chat tab adds the compaction notice (the "Compacting" label lasts about 60 ms in the fixture and is not observed). **S1** Changes shows 4 rows and its badge says 4 (the click that opens the diff is step 18). **S4** Input and Output tokens, "Cost with subagents" ($0.01) and 2 turns. **S5** a Finished row for the child with an Open button named after the task; Open shows the child with its crumb and the crumb returns. **S6** Markdown and JSON through the save dialog (`files.simpleDialog.enable`): the `.md` has the prompt text, a User heading and `\n` line ends, the `.json` parses with its messages and the full text, and the Export section warns about it; both files live in a temp folder that the step deletes. **W1/W2** Changes and Session at 300 and at 900 px of side bar: no sideways overflow, nothing outside the document, no `style`. **C4/C5** empty and filled Changes and Session in the four themes: text contrast >= 4.5. **C6** the fill of the high meter against its bar, read from a screenshot of the meter, >= 3 (3.12 in light, 5.63 dark, 8.18 hc-dark, 5.47 hc-light; `getComputedStyle` of the `::-webkit-meter-*` pseudo-elements reports transparent). NOT covered: a chat TAB of the editor (W2 is a wide side bar), the meter below 80 %, a subagent still running in the Session list, the chips at 900 px, the native save dialog without `simpleDialog`, macOS, Linux, a screen reader | `55a-chat-<theme>`, `55b-export-dialog`, `55c-<changes\|session>-<300\|900>`, `55d-session-<theme>` |
| 56 chat font size (#236) | The chat takes `chat.fontSize` and `chat.editor.fontSize` of VS Code, on one `TOOLS MARKDOWN` turn in the dark theme. **F0** untouched: text 13 px, code and tool output at the editor's size, and at 170 px of side bar the header keeps its one row. **F1** 20 and 18 apply to the same document, the message meta in proportion. **F2** at 20 px and 300 and 170 px of side bar nothing is outside. **F3** the view hidden and shown is a new document with the size in its HTML, also when the setting changes while it is hidden. **F4** a chat tab and the Quick start box take 16 px live, the pills stay at 12. **F5** a tab hidden behind an untitled file takes 18 px when it returns, without a new document. **F6** no `style` attribute in the body and no CSP error. NOT covered: sizes above 20, a theme change with a size set, macOS, Linux | `56a-font-20`, `56b-tab-and-quick-start` |
| 37 README crops in a chat tab (#126, #149) | The four images of the root README that show the chat, taken with the chat in an editor tab beside `src/sample.ts` (the default mode) instead of the side bar; `--steps 37` regenerates them alone. SYNTHETIC fixture, dark theme. Cells: **R1** the chat is in a tab of another group than the code and 400-900 px wide (the width is printed); **R2** the `MARKDOWN` reply of the tab has highlighted code, a table and Copy buttons; **R3** the agent and model panel of the tab has the Agent and Model columns side by side and, when `opencode/glm-5.3-flash-free` was chosen, Reasoning under the model list inside the Model column, and Escape closes it; **R4** Fork from here, in a new tab after two turns, opens in the same tab with the "Forked from" crumb and only the first exchange; **R6** the permission card of the `ASK_PERMISSION` turn of step 5 shows in a new session of the tab and the turn ends after Allow once; **R5** the four crops exist in the crops directory and are four different files (their md5 is printed as data); **T1-T4** no workbench hover card (the command center tooltip) is visible when each crop is taken, for 37b the keyboard focus is still on "Fork from here" and for 37d it is inside the permission card. Leaves `chatLocation` at `sidebar` and no editor open. NOT measured: macOS, Linux, other themes | `37a-tab-markdown`, `37b-tab-fork`, `37c-tab-chip-panel`, `37d-tab-permission` |

After every step it asserts the webview logged **no CSP violation and no uncaught exception**. At
the end it asserts that the fixture wrote its state file, which proves the server that answered was
the fixture. Two `warn`s are expected to show up now and then: the contrast of a weak highlighted
token in a theme that is not strict (step 4), which depends on the colours, not on a model; and
VS Code's own "Found unexpected null" race while it mounts the webview, which is VS Code's, not
ours (only that exact message with that stack; any other exception still fails).

**"Always allow".** The script only opens that panel (the "Always allow…" toggle), checks it, goes
Back and presses "Allow once". It never asks for "Yes, always allow": the click helper throws on
that text, and before every button click it checks in the page that the element under the pointer
is the intended button and not an /always/ button other than that toggle. That does not cover a
layout shift in the few milliseconds between the check and the click, nor clicks made by selector
(textarea, file links, code buttons), which never target a request card.

## How the extension runs the fixture

`src/extension/testLaunch.ts` lets the extension run a `.mjs` as its server through Node. It was
only on in `ExtensionMode.Test` (the `fake-server` integration suite); this run launches VS Code
with `--extensionDevelopmentPath` and no `--extensionTestsPath`, which VS Code treats as
`ExtensionMode.Development`, so it is also on there, but only with `OPEN_VS_CODE_VISUAL_FAKE=1` next
to `OPEN_VS_CODE_TEST_NODE` (an absolute Node path). Only `vscodeProcess.mjs` sets them. An
installed `.vsix` is in production mode and never runs a script as a server, whatever the
environment holds. The profile's `openVsCode.opencodePath` is the fixture, and the fixture reads
`FAKE_OPENCODE_MODE=visual` (a bigger catalog, a `find` that walks the folder), a state file and a
one-hour lifetime. Prompts carry plain trigger words that the fixture reacts to (`MARKDOWN`,
`LONG`, `ASK_PERMISSION`, `ASK_QUESTION`, `SUBAGENT`, `TOOLS`, `BROKEN_READ`, `COSTLY`,
`EDIT_FILES`, `LARGE`); the header
of `fake-opencode.mjs` says what each one plays and where its shape comes from.

## Where things go

- Screenshots: `.vscode-test/visual/shots/` (ignored by git); a filtered run writes to
  `shots-partial/` instead. The paths are printed at the end.
- README crops: for the shots listed in `README_CROPS` (`run.mjs`), a PNG of only the chat
  webview goes to `.vscode-test/visual/readme/` (the full-window shots carry the VS Code logo
  watermark, toasts and the temporary workspace path). The images of the root README
  (`docs/images/`) are copied from there BY HAND after looking at each one. The four that show
  the chat (Markdown reply, fork, agent/model panel, permission card) come from step 37 (`37a`,
  `37b`, `37c`, `37d`), with the chat in an editor tab; the side bar shots `02b`, `11c`, `12b` and
  `05b` are no longer cropped. Since the run moved to the synthetic server the text in them is the
  fixture's, not a model's: check
  that no user path or leftover card appears.
- Profile and extensions dir: `.vscode-test/visual/user-data` and `extensions`, wiped at the start
  of every run. Your own VS Code and its `settings.json` are not touched.
- The fixture's state file: `.vscode-test/visual/fake-opencode-state.json` (wiped at the start). The
  run also points `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` to
  `.vscode-test/visual/opencode-xdg` as a safety net; the fixture writes nothing there.
- The workspace is a temporary folder with `src/sample.ts` and a dummy `.env`, deleted at the end.
- At the end, after an exception, and on Ctrl+C / SIGTERM, VS Code is closed with its whole process
  tree (`taskkill /T /F` by absolute path on Windows, process group on POSIX) and the workspace is
  deleted. A hung CDP call is cut after 20 s so that cleanup is reached. A `kill -9` of the script
  itself cannot be handled: then VS Code and the fixture stay and must be closed by hand.

## How it works

- `vscodeProcess.mjs`: gets the `stable` VS Code that `@vscode/test-electron` caches in
  `.vscode-test/`, launches it with an isolated profile, `--disable-extensions`,
  `--extensionDevelopmentPath`, a free `--remote-debugging-port` and a clean environment
  (`ELECTRON_RUN_AS_NODE` and `VSCODE_*` removed, plus the fixture variables above).
- `run.mjs`: Playwright (`playwright-core`, no browsers downloaded) connects to the workbench over
  CDP for real mouse and keyboard, screenshots and the command palette.
- `webviewCdp.mjs`: the webview is an out-of-process iframe that Playwright does not expose, so it
  is reached through its own CDP target (`type: iframe`, `extensionId=sergwei.open-vs-code`) with
  `Runtime.evaluate` inside `iframe#active-frame`, and `Log.enable` to catch CSP violations.
- The profile sets `window.dialogStyle: custom` (step 9): a modal dialog drawn by the workbench is
  DOM (`.monaco-dialog-box`) that Playwright can press, whereas a native one is an Electron message
  box that CDP cannot see. If step 9 fails with "the confirmation modal never appeared as DOM", the
  style was not honoured; do not work around it in production code (see the plan, risk 1).
- The profile sets `openVsCode.chatLocation: sidebar` (the `chatLocation` option of `startVSCode`,
  `'sidebar'` by default, `null` writes no key). Since E5 (#77) the extension's own default is
  `editor`, and steps 0-26 judge the chat in the side bar; the default itself is judged by D0 of
  step 25 (a window with `chatLocation: null`) and by step 31 (the key taken out of the live
  profile).
- Themes change by writing `workbench.colorTheme` into the profile's `settings.json`, which VS
  Code reloads live.

## Troubleshooting

- "could not connect to VS Code over CDP": another VS Code with the same profile, or the window did
  not start. Look at the screenshot `FAIL-*` of the failing step.
- A step fails waiting for the server: look at `exthost/sergwei.open-vs-code/OpenCode.log` of the
  run (under `.vscode-test/visual/user-data/logs`). `binary detection failed: spawn EFTYPE` means
  the seam of `testLaunch.ts` was off in the extension host (see "How the extension runs the
  fixture").
- Selectors (`.activitybar`, `.notification-toast`, `#status.editor.selection`) are internal to VS
  Code, not API: a new release may move them.
