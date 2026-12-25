# Project Analysis

The feature inventory was reviewed against the repository on 2026-12-15.
The architectural overview was originally audited at `0d6092b` on 2026-08-05.
Dated sections record the rollout of individual changes. See the
[test guide](tests/README.md) for suite ownership and the
[performance analysis](tests/PERFORMANCE_ANALYSIS.md) for benchmark results.

## Harness feature inventory

| Area | Workflows to exercise |
| --- | --- |
| Accounts and collaboration | Sign up, sign in, sign out, and change passwords with revocation of other login sessions. Verify owner, member, and admin permissions. Share chats with revocable invite links, link several agents with one active at a time, set per-chat names and avatars, and observe live presence and typing. |
| Agents and models | Create, categorize, duplicate, import/export, and customize agents. Configure identities, ordered prompt and reminder libraries, peer attribution, built-in capabilities, skills, MCP, memory, approval rules, and sub-agent rosters. Configure provider accounts or API keys, model discovery or manual entries, inference and reasoning options, session model selection, and agent/sub-agent overrides. |
| Sessions and chat | Start, rename, auto-title, disable, duplicate, import/export, pin, organize, and search chats. Use nested folders with inherited source roots and personal organization for joined chats. Send silently or passively, set slow mode and response/hand-off delays, quote several selections, edit or reword text, copy links, and delete parts or ranges. |
| Turn and context control | Watch live text, reasoning, tool cards, token/cache usage, and request diagnostics. Stop, time out, resume, regenerate, and switch response versions. Use prompt preview, dynamic JavaScript and conditionals with session variables, step-based reminders, `/eval`, `/new`, `/compact`, `/autoCompact`, and the remaining composer commands. |
| Planning and collaboration tools | Use `visualize` for interactive charts and diagrams in a sandboxed chat frame, `ask` for structured human decisions, `sleep` to wait within a turn, `yield` to hand the next turn to a linked agent, and `task` for independent background children with reviewable approvals and return reports. Maintain todos and draft, revise, and approve a plan in the transcript. |
| Files, shell, and attachments | Exercise `workspace://`, `agent://`, and `session://`, workspace mentions, bounded reads, write/edit diffs, and conflict-checked turn Revert/Reapply. Run agent or composer shell commands, interact with live terminals, and wait, detach, or stop jobs. Upload, preview, embed, search, reuse, download, copy, and publish attachments. |
| Tool orchestration and access | Discover live tools with `list` and `info` and compose calls with `exec`, including parallel work and session-persisted JSON results. Exercise capability toggles, path and command approvals, sandboxed launches, reviewed host retries, and live authorization changes. |
| Web, skills, and MCP | Fetch readable pages and search via configured SearXNG. List and read library-assigned, project, and toolkit skills. Link toolkit roots and configure standalone MCP servers, refresh and search catalogs, call tools, browse prompts and resources, and retrieve complete large outputs. |
| Persistent memory | Manage an agent's memory bank, save/correct/forget entries, search by meaning, and recall relevant memories into later chats using local embedding models. |
| Scheduled tasks and notifications | Configure one-time or recurring tasks with timezone, agent, model, optional workspace, and task-scoped approvals. Run now, pause, resume, archive, and inspect run chats and outcomes. Exercise the notification inbox, toasts, desktop delivery, and pending questions and approvals. |
| Editors, appearance, and deployment | Use Markdown, math, code, literal HTML previews, draft recovery, fullscreen editing, editor scripts, shortcuts, and custom themes, CSS, fonts, and layout. Verify the self-hosted launcher, configuration, updates, rollback, migrations, and maintenance separately from in-chat tools. |

Tool availability is resolved for the current agent, invoker, session, mode, and
configured integrations. A live harness test can discover its own tools through
`list` and `info` when available. Composer actions, browser settings, account
changes, and deployment checks need a user or an external test driver. Record an
unavailable prerequisite separately from a feature failure.

## Shared browser

The right sidebar holds Session, shared page tabs and a local URL draft.
Session has a fixed width. Pages remember the last sidebar width. On the local
Electron host they fit the pane at native display density. Standalone hosts
stream a 1280 × 800 page. Each viewer and agent selects independently.
Members with control and agents can interact concurrently. Web links in
messages open shared tabs by default for members with control.

Convex verifies membership and issues short-lived viewer tickets. The sidecar
owns tab selection, per-tab queues, approvals and in-memory tool observations.
Agent access requires site approval. Human navigation does not grant it.
Remembered loopback approvals cover localhost, 127.0.0.1 and [::1] on the
same scheme and port. Use a managed shell job with `wait: 0` for dev servers
and check readiness before navigating.

When Electron starts the server, its main process owns sandboxed
`WebContentsView` pages. A private authenticated connection carries typed
commands from the sidecar. The trusted workspace places the selected view.
Native menus leave the page in place. Chromium visibility tracking switches
to a temporary live mirror when workspace overlays cover it. The page stays
alive during tab changes and workspace reloads.
Standalone hosts use Playwright. Remote and read-only clients receive the
selected tab's shared JPEG stream and idle PNGs.

The host saves ordered addresses and separate Electron and Playwright profiles
under its browser directory per conversation. Loopback services are isolated by
protocol and port. Reopening a conversation restores tabs without loading them.
Closing tabs preserves saved sign-ins. Owner reset and conversation deletion
clear browser data. See the [browser suite](tests/browser/specs/built-in-browser/browser.spec.ts)
and [Electron test](tests/features/built-in-browser/browser/native.test.ts).

## Scheduled Tasks and Notifications

The Tasks page supports one-time runs and minute, hour, daily, weekly, and
monthly recurrence. Calendar schedules honor the configured timezone, weekday
selection, and monthly date or weekday position. Each run creates a dedicated
session with the saved prompt, agent, model settings, and optional workspace.
Run Now keeps the calendar schedule. Tasks prevent overlapping runs and collapse
missed occurrences to the latest due time. Run history links to each session and
records its outcome. Task-specific shell and path grants require admin review and
are checked against the current workspace revision.

The durable inbox distinguishes ordinary notifications from requests that need
attention. Events include shared-chat messages, completed and failed agent turns,
scheduled task outcomes, tool approvals, and structured questions. The browser
can deliver toasts and optional desktop notifications. Users can review requests,
respond to approvals, navigate to the relevant chat, and manage read history.

See the [scheduler model](packages/convex/src/model/tasks/dispatch.ts) and
[notification records](packages/convex/src/model/notifications/records.ts).

## Agent Memory

Each agent has a persistent memory bank with an editor and keyword and semantic
search. `search_memories` retrieves matching entries and their revisions.
`update_memory` adds, corrects, or forgets entries. Automatic recall is a
separate agent setting. It embeds relevant conversation input and adds bounded
excerpts to the provider context, accounting for memories the agent already saw
and the available context budget.

Embedding inference runs locally in the sidecar. Harrier and Granite are
available as on-demand models. Settings expose download and indexing progress,
switching, retry, cancellation, and disable. See the
[memory model](packages/convex/src/model/memory/operations.ts) and the
[local memory test guide](tests/README.md#local-memory-models).

## Turn changes and release cleanup (2026-10-30)

The pre-release schema baseline was 33, with an empty public migration manifest.
Turn checkpoints are the sole restore mechanism: the changes summary publishes
net file changes, previews diffs, and offers conflict-checked Revert/Reapply.
The sidecar stores exact bytes and journals restores in `turn-checkpoints`;
workspace writer reservations cover parent/subagent groups and background jobs.
The old per-file store, `/workspace/restore-latest`, and its Convex action have
been removed. File tools return paths, edit/byte counts, and capped diffs without
per-file checkpoint IDs. Existing legacy checkpoint files are unused; this
cleanup does not delete local data or migrate historical tool results.
The release deployment framework remains for future public migrations. Restart
the sidecar after updating.

## Persistent MCP connections (stage 1, 2026-10-20)

Standalone MCP servers now support supervised local stdio commands alongside
HTTP, SSE and WebSocket. Connections persist per owner, actual session, agent,
server and configuration revision. The backend journals revocation and reconciles
live sidecar state; workspace transitions close idle clients and reject active
operations. Session/agent deletion and server configuration changes schedule
cleanup. Unexpected loss requires explicit reconnection, preserving uncertainty
about interrupted calls. Local commands retain admin and tool-approval gates.
Secret environment bindings are separate credential records; status exposes only
bounded redacted stderr. The [External MCP Tools](#external-mcp-tools) section
describes the current configuration. Stages 2 through 4 added durable calls,
complete catalogs, and structured result handling in subsequent changes.

Nonfatal MCP SDK diagnostics, including late progress notifications, are bounded
and redacted without closing healthy connections. Actual transport closure and
operation timeout cleanup still report session loss. Failed MCP approval checks
are delivered as individual tool errors before dispatch, preserving unrelated
calls and the conversation; lost-runtime errors include the recorded reason.

## Durable external MCP operations (stage 2, 2026-10-20)

Agent-stream MCP calls now reserve durable operation identities before dispatch.
The sidecar journals dispatch and retains canonical successful text output until
Convex stores and acknowledges it. Repeated starts attach to that identity;
changed arguments are rejected. Backend handoffs checkpoint pending tool calls,
retain execution-generation fencing, and resume waiting before the next provider
step. SDK transcript patches cannot replace authoritative pending/result state.
Completed backend records serve retries without another toolkit invocation.

Settings expose independent startup, inactivity and absolute deadlines; progress
resets inactivity only and appears in reactive tool cards without invented totals.
Stop/revocation journals cancellation independently of a watcher. Pre-dispatch
cancellation blocks delayed starts; dispatched cancellation sends protocol
cancellation and closes the fenced connection after bounded cleanup. Late results
cannot overwrite cancellation. Process/sidecar loss is terminal and never silently
replayed. Minute maintenance retries acknowledgement and reclaims deleted-owner
journals after a stale-request grace period. Explicit storage/capacity failures
preserve uncertainty rather than silently truncating canonical successful results.
The [timeout settings](packages/client/src/components/chat/entities/user/mcp-timeouts.tsx)
show current defaults. Existing remote records retain legacy absent-field defaults.

## Complete MCP catalogs and stable brokers (stage 3, 2026-10-21)

Discovery now follows all continuation cursors and publishes versioned catalogs
atomically. Failed refreshes retain the prior usable revision; unchanged refreshes
retain opaque tool identities. Full definitions, including large schemas, original
descriptions, output schemas, annotations and metadata, use blob storage behind
paginated summary rows. Invalid or unsupported schemas receive explicit diagnostics.
The SDK Ajv provider validates schema constraints and arguments without permissive
fallbacks; modern draft 2020-12 and explicitly declared draft-07 are supported.

Standalone servers can opt into a per-server agent selection for broker access.
`search_mcp_tools` provides bounded server/tool pages and call-ready input contracts
as JSON objects, including intact local schema definitions and safety annotations.
Output schemas, extra metadata and full definitions are opt-in views; common fields
are not repeated inside metadata. Oversized views use explicit character ranges:
`hasMore` marks continuation, while `inputSchemaComplete` identifies a response
containing the whole input contract. All fragments must be joined before use.
Catalog revisions identify reusable contracts across turns. Immutable stored blobs
provide the durable definition cache; each execution also memoizes authorized reads
within a bounded cache keyed by catalog revision and blob. Every read rechecks access,
and replaced catalogs invalidate old callable targets. Input and backend output validation
use full schemas independently of the selected presentation view. Output validation is
committed with the canonical result, so errors survive retries and backend handoffs;
rejected output remains available for inspection.
`call_mcp_tool` takes a readable tool name and uses the existing authorized durable
operation path. Session-scoped names retain native names where possible and add
numeric suffixes for collisions. Names never retarget: replaced catalogs require
a new search. Database identities remain internal to authorization and approval
checks. Server discovery, protocol calls, provenance, and full-output retrieval
also use readable names; pending and completed tool cards show the actual target.
Broker approvals are scoped to exact targets. Server/tool restrictions,
configuration revisions and generation fences are rechecked, including immediate
cancellation when availability narrows. Existing direct selections remain usable.

Manifest version 2 adds only the stable brokers at an invocation boundary, retaining
frozen prompts and direct definitions. Literal immutable MCP notes announce changing
availability. Live `tools/list_changed` notifications schedule a safe refresh against
the same process. Frozen definitions are pinned until their session cache is released;
unreferenced revisions and abandoned uploads have bounded cleanup. Settings expose
catalog refresh, paginated policies and complete-definition downloads. Stages
4–7 added richer results, linked toolkits, and REA conformance coverage.

## MCP results and linked toolkits (stages 4–7, 2026-10-25)

External MCP results preserve versioned content blocks, structured data, tool
errors, metadata, and initialization guidance. Prompts and resources use scoped
broker operations with pagination, explicit insertion/reads, and the existing
approval and durable-operation path. Large canonical results use blob storage;
provider previews expose their limits rather than clipping canonical evidence.
Sampling and elicitation remain unsupported. See the
[protocol tool](packages/convex/src/model/tool/mcpProtocol.ts).

Toolkits link existing toolkit roots through `.agents/toolkit.json` and
automatically discover sibling skills. Agent selections and component settings
control access; there is no toolkit master switch or per-session override.
Linking a toolkit and selecting it for an agent authorize its MCP tool, prompt,
and resource calls without further per-call approval. Standalone local MCP
servers retain target-specific approvals; live role, selection, component, and
read-only restrictions still apply to toolkit calls.
The accepted manifest snapshot is durable, and Refresh applies valid changes
without a separate approval step. Changes invalidate affected live sessions.
Canonical skill directories merge origins across toolkit and workspace
discovery without granting ordinary filesystem permissions. Relative launch paths
resolve from the toolkit root; `${workspace}` selects the primary session source
in arguments, working directories, and configured nonsecret environment values.

Managed toolkit installation, configuration import, prerequisite-check UI, and
their temporary migrations have been removed. Users update linked toolkits with
their own tools. This stage used pre-release database baseline 34. See the
[toolkit authoring guide](packages/core/src/toolkits/guide.ts) and
[toolkit tests](tests/features/toolkits).

Stage 7 adds opt-in real REA conformance through production backend model/action
code and sidecar catalog/operation handlers with an in-memory Convex adapter.
REA 6.7.0 exposes 207 usable tool definitions and five skills. Static JavaScript
analysis, later-turn evidence retrieval, independent chats/children, lifecycle
revocation, handoff, cancellation and failure recovery are covered. Real native
providers were unavailable in that test environment. See the
[opt-in REA test](tests/features/toolkits/rea.test.ts) for scope.

## Personal agent folders and skills (2026-10-09)

Agents can explicitly assign persistent writable homes on the sidecar, separate from session
folder sources. Managed homes use stable owner/agent IDs under sidecar data;
admin owners can choose an existing custom directory. Home changes offer
Carry over (copy current files) or Change only (add pristine assigned skills),
preserve the old directory, and never replace destination files. Duplicate paths,
including identical files or file/directory collisions, abort during preflight.
Existing directories merge. A race or I/O interruption can leave partial additions;
retries resume those additions and preserve subsequent edits without rollback deletion.
Selecting a registered home adopts its files and skills without copying. Duplication copies the home;
agent deletion offers cleanup of its final managed home. Settings append Context
and Files to Behavior. Folder availability is checked without creating anything;
missing homes can be recreated or moved, restoring pristine assigned skills.
Detaching persists across chats, preserves custom/shared folders, and optionally
deletes a final managed home through durable work. Switching to a managed folder
requires detaching first. Turns never create an unassigned home, and personal-scope
guidance is emitted only when the assigned folder is available.

An owner-scoped skill library stores complete pristine bundles. Assignments
create independent editable copies under each agent home's `skills/` directory, exposed as `agent://skills/...`.
Delete/reassign restores a clean copy. No skill-count or bundle-size quotas
apply; file installation and copying stream data, while UI lists, discovery,
and model reads use bounded responses. UI lists accumulate pages with virtualized infinite scrolling. YAML frontmatter follows the Agent Skills
format, and optional harness metadata is preserved without executing hooks or
provisioning toolkits. Metadata comes from assigned copies each turn;
full instructions and resources are read on demand.

At this stage, file tools selected a root with a `scope` argument. Current
file tools and shell working directories use path aliases, including `agent://`
for the personal home. Dynamic file helpers still take scope options.
`agentDir` exposes the home and `workDir` identifies the project. A compact
catalog includes available skills up to 10,000 characters with descriptions
capped at 1,000 characters. `list_skills` provides search and exact continuation
when the catalog is truncated. Existing approvals, admin gating, plan-mode
restrictions, and shell authority remain in effect.

Mutation-scheduled operation records drive reactive progress and retries.
Stable owner-scoped home records share skills, revisions, and operation state
across member agents. Home leases fence turn reservations; sidecar locks cover in-flight files and
background jobs across sessions. Home transitions revoke old-home grants before
releasing the agent. Filesystem journals reconcile interrupted publishes.
Text reads now bound allocation before reading and expose byte continuation;
edit snapshots and linked-file previews also enforce read-process budgets.
Restart the sidecar after updating.

## Project skill discovery and stable catalog context (2026-10-18)

Filesystem sources have an inherited, per-source **Allow `.agents/skills`** option,
enabled by default. Discovery reads only `<source>/.agents/skills/<name>/SKILL.md`;
it does not walk ancestors, nested projects, other harness folders, or the sidecar
user's home. Existing metadata validation and symlink restrictions apply. Project
skills remain in place, independent of library installations and assigned copies.

The runtime combines enabled assignments and enabled project sources into one
bounded catalog with origins and distinct paths. Assigned skills appear first,
followed by configured sources in order, with names sorted within each source.
`list_skills` searches and pages all sources, including for agents without homes,
and rechecks the live invoker and workspace. A changed catalog invalidates only
its continuation cursor: callers restart listing without that cursor.

Skill metadata is refreshed between invocations and announced through immutable,
hidden transcript notes. Notes are logically anchored before the assistant output
that first consumed them; retries and resumed tool steps reuse the same snapshot.
Changes append another bounded catalog, while previous notes and file/tool results
remain unchanged. Skill notes are literal and never run through prompt helpers.
Compaction or an agent switch reintroduces catalog context when needed. Discovery
disabling affects automatic exposure, not ordinary file access or prior history.

Skill-only operations no longer advance the home revision. Source configuration
revisions remain separate from filesystem access revisions, so discovery-only
toggles also preserve path approvals. Catalog hashing uses Web Crypto, so tool
modules remain compatible with the Convex default runtime.

Workspace guidance is also persisted as literal, immutable transcript notes.
Folder renames, source changes, and personal-folder availability changes append
updated context without rebuilding the system prompt or earlier history. Retries
reuse the notes prepared for that logical invocation. Workspace/home transitions
revoke stale path grants while retaining prompt snapshots. File and shell tool
descriptions capture personal-folder guidance in the manifest; unavailable tools
remain in the frozen wire shape and reject execution. Filesystem operations still
check the active execution, invoker privileges, and current access. Explicit
`/eval`, privilege changes, and session removal retain their snapshot reset behavior.
Sender-name sharing and other-agent masking are captured with the snapshot too,
so changing presentation settings does not reformat earlier provider history.
File mentions without a saved snapshot retain a fixed unavailable marker rather
than rereading the workspace on subsequent requests.

The temporary pre-release migrations successfully enabled discovery on existing
test-data sources and cleared old session caches once. They have been removed,
and the schema baseline is now 22 with an empty release migration list. Restart
the sidecar after updating, because it has no hot reload.

## Session folders, nesting, and source directories (2026-10-05)

Folders now support a nested organizational tree. Each folder has an optional
parent and a position within its sibling list; existing folders remain roots.
Subfolders keep their own names and icons and inherit sources exclusively from
the top-level ancestor. The total folder limit remains 100, including descendants.
This additive change needs no migration or pre-release baseline bump.

Expanded sidebar folders show child branches before their directly assigned
sessions, with independent pagination and collapse state. Parent collapse hides
the whole branch. Pickers search full folder paths. Header drag edges insert
siblings; centers nest folders. Menus expose the same operations on mobile and
keyboard. Optimistic folder moves update topology while keeping workspace
authority based on committed server context, with rollback on failure.

Organizational moves within one workspace commit atomically without blocking
streams or clearing approvals and caches. Changes in workspace authority guard
all owned sessions and sub-agent sessions in the affected branch with transition
leases and sidecar activity checks. Source changes and shared-session restrictions
apply to every descendant; ancestor locks block conflicting work. Access-changing
branch moves require a preview confirmation that is revalidated before commit.
Promoting a sourced subfolder copies its inherited sources into an independent
root; nesting a sourced root replaces its own configuration with inheritance.
Both configuration operations require admin access. Deleting a folder removes
its entire branch while preserving chats and pins, moving sessions to the surviving
parent or Ungrouped. Other users' personal organization stays independent.

Sessions now belong to an optional owner-managed `sessionFolders` record. A folder
has a label, optional icon, and manual sibling position. Top-level folders own
ordered source directories and a source revision. No folder means Ungrouped with no filesystem context. Sources
are optional; ordinary users can organize chats, while source editing retains
the existing admin requirement. Source paths refer to the sidecar server.

The sidebar combines independently paginated groups (20 rows per load) in one
virtualized scroll. Personal pins appear only in the collapsible Pinned group,
whose header remains visible even when empty. Joined sessions default to Ungrouped
and can be placed in each member’s own folders without sources. This personal
placement lives on `userSessions.folderId` and never changes the owner’s workspace.
Folders containing joined sessions cannot gain sources until those sessions move
out; deletion moves personal placement to the surviving parent while preserving pins. Activity orders rows,
while folder order is manual. Desktop rows can be dragged to folder headers or
Pinned; menus provide moving and reordering on mobile. Search remains flat and
shows each result's folder. The folder picker uses a searchable combobox. Folder plus buttons select a destination for a lazy
new session, with a separate draft for each folder. Folder buttons themselves
are draggable. New Session uses the last selected folder, remembered per user
on this device, and falls back to Ungrouped if the folder is unavailable.
Session drops update the sidebar immediately, reconcile with the independently
paginated groups, and roll back on failure.

Workspace authority is derived from the owner's top-level folder at read time, including
for child sessions. The first source is the relative-path and shell base; other
sources use absolute paths. The sidecar receives the resolved source context on
each operation instead of persisting a session-to-directory binding. Canonical
source validation, symlink checks, and the existing path approval policy remain
in effect. Source membership does not grant sensitive-path access. See
[Shell Jobs](#shell-jobs) for the current sandbox and approval behavior.

Source changes use transactional transition leases plus sidecar activity checks.
Active streams, processing turns, children, filesystem operations, and background
shell jobs block source-affecting changes. Destination revision checks prevent a
move from inheriting sources changed during preparation. Changes revoke path
grants while retaining frozen prompts, tool schemas, and other approval rules.
The next invocation appends the changed filesystem context to the transcript.
Folder deletion keeps chats and pins and moves sessions
to the surviving parent or Ungrouped. Turn checkpoint restoration rechecks
current access for every target before changing any file.

The approved pre-release data reset migrated existing memberships to Ungrouped
or Shared, cleared legacy workspace bindings and path grants, and removed stale
caches. A subsequent migration moved legacy Shared memberships to Ungrouped.
These temporary migrations were applied to the local test data and removed. The
current pre-release schema baseline is version 22 and the public migration
manifest is empty. Restart the sidecar after updating, because it has no hot reload.

Stream token patches and heartbeats renew the five-minute lease at most once per
minute, reducing contention with stop mutations. Ordinary engine stop checks use
a query snapshot; only a requested timeout calls the stop mutation. Repeated stop
requests reuse the pending finalization instead of scheduling another one.

## Maintainability update

The major orchestration files now delegate to modules with distinct owners:

| Area                   | Coordinator / public API                           | Extracted responsibilities                                                                                                                                                                    |
| ---------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stream engine          | `model/stream/engine.ts`                         | `engine_setup`, `engine_step`, `engine_output`, `engine_approval`, `engine_log`, `engine_watchdog`                                                                                            |
| Provider history       | `model/stream/history.ts`                        | Ordered content conversion, tool pairing, approval preview, and sender handling in `history_*`                                                                                                |
| Provider options       | `model/provider/options.ts`                        | `model_factory`, `reasoning_options`, `reasoning_replay`, `inference_options`                                                                                                                 |
| Durable streams        | `model/stream/lifecycle.ts`                        | Claims, progress, metadata, terminal transitions, cleanup, control, and reservations in `lifecycle_*`                                                                                         |
| Sessions               | `model/session/sessions.ts`                        | Access, queries, settings, duplication, workspace, and teardown in `session_*`                                                                                                                |
| Shell                  | `model/tool/shell.ts`, sidecar `shell/registry.ts` | Transport watching, deadlines, output accumulation, process interaction, output ring, subscribers, and shared `core/shell/job-protocol.ts`                                                    |
| Settings / approval UI | `user-settings.tsx`, `tool-approval-picker.tsx`    | Pure form mappings, ordered save orchestration, approval policy, mutation controller, and keyboard interaction                                                                                |
| Scrolling              | `lib/scroller.ts`, message-list hooks              | `scroll-coordinator` owns operation priority/cancellation; bindings own DOM subscriptions; observers measure changes; follow/frame modules own animation; initial-position owns first restore |
| Styles                 | `globals.css`                                      | Ordered imports of theme, base, messages, scrollbars, variants, popups, editors, and utilities                                                                                                |

The public entry points, core package, path aliases, transaction ordering, and
lazy provider/action boundaries are retained. Generated barrels exclude
internal settings helpers. The scroller remains a substantial policy class;
its DOM subscriptions, animation, and operation ownership now live separately.
Further splitting should follow actual responsibilities rather than line count.

Three intentional compatibility changes accompany the refactors:

- Operational sidecar HTTP, MCP, and SSE requests require a dedicated
  `SIDECAR_SECRET`. The runner provisions matching backend and sidecar values;
  only readiness at `/health` is public. Internal requests reject redirects,
  and shell job environments strip this credential. External MCP credentials
  and arbitrary configured URLs retain their existing behavior.
- Dynamic JavaScript executes in a fresh QuickJS guest inside a disposable
  browser or Node worker. Defaults are 64 MiB guest heap, 1 MiB guest stack,
  a one-second guest execution budget, and a five-second worker deadline.
  Sidecar concurrency is two workers plus 32 queued requests. Guest code has
  no host process, DOM, network, or ambient filesystem access. Backend file
  helpers require separately authorized workspace context; browser previews
  have no file authority. Errors abort the batch, without committing partial
  environment changes. Preview results are asynchronous and stale results
  are discarded. Direct synchronous interpreter callers must initialize the
  evaluator first; production callers use the async request/worker boundary.
- External MCP tools default to allowed in plan/read-only mode unless their
  saved tool metadata explicitly sets `allowInReadOnly` to false. The wrapper reloads
  mode and configuration before each invocation, including during a running
  turn. This setting controls permission to run, not whether the external
  server can make changes. The new
  field is optional, so existing databases need no backfill.

These changes improve isolation and maintainability; they do not resolve all
product TODOs or establish public-release readiness. Authenticated end-to-end
smoke testing against real providers and WebKit execution remain release checks.
The browser fixture exercises production hooks and bundled workers with local
rows; it does not exercise the whole authenticated application.

## Executive Summary

Corvori is a self-hosted AI workspace for agentic coding
workflows, creative writing, and collaborative chat sessions. It is a Bun
workspace with four main packages:

- `packages/client`: React 19 and Vite frontend
- `packages/convex`: Convex backend, data model, actions, and business logic
- `packages/core`: shared runtime-neutral types and helpers
- `packages/sidecar`: local Node/Hono service for MCP, workspace, shell jobs,
  and image/agent I/O

The application is organized around sessions. A session can contain humans,
linked agents, messages, files, workspace bindings, tool approvals, request
logs, a session mode (normal or plan), a plan document, a todo list, a command
queue, background sub-agent children, and a durable stream for the currently
running agent turn. Users create agents with prompts, reminders, tools, memory,
appearance, and context behavior. Model and reasoning selections are set per
session and can be overridden by an agent. Inference parameters belong to each
configured model. The first created user becomes an admin. Admin users can
configure local workspace sources and use local file and shell tools.

The current runtime loop is:

1. A user signs in through Better Auth and Convex.
2. The user creates, joins, or opens a session.
3. The session may have a bound workspace, a mode, and one active linked agent.
4. The user submits text, attachments, slash commands, `$ <command>` shell
   invocations, or `@path` file mentions.
5. Convex stores the user/system/assistant turn as a `messages` doc plus
   version-1 content rows in the `messageContents` side table (an over-budget
   send fans out across several segment rows on insert).
6. If an agent should respond, Convex reserves a durable `streams` row; the
   processing message doc and its active content segment are created on claim
   (deferred, debounced through `fireAt`).
7. A Convex Node action builds prompts, history, provider options, tools, file
   context, and workspace instructions — reusing the per-(session, agent)
   snapshot in `sessionCache` so the provider request prefix stays
   byte-identical across turns.
8. AI SDK provider output patches the active content segment in realtime; when
   a segment passes the split byte cap it is sealed and a new segment row is
   appended to the same turn.
9. Tool calls may run through builtin web tools, plan tools, todo tools, the
   sub-agent `task` tool, external MCP tools, or local workspace/shell tools.
10. The stream completes, provider-retries, pauses for tool approval, spawns
    background sub-agents, stops, fails, is resumed later, or regenerates an
    existing agent turn as a new selected version.
11. The React client observes Convex updates, maintains a byte-bounded
    segment-granular message window, and renders stable virtualized message
    rows.

Standing architectural themes (established in earlier revisions, still true):

- **Background sub-agents**: an agent can delegate to another owned agent
  through the `task` tool. The engine spawns a hidden child session, settles
  the tool call immediately with an acknowledgment, and delivers the child's
  report to the parent later as its own message part.
- **Request-prefix freezing**: evaluated invoke prompts and the tool wire shape
  are captured once per `(session, agent)` in `sessionCache`, and Anthropic
  cache breakpoints are applied on top, so the prompt cache is not invalidated
  by mid-session state changes.
- **Injected notes and reminders**: mode changes, workspace re-binds, queued
  commands, interval reminders, and todo nudges are persisted as hidden typed
  messages instead of being re-injected per request.
- **Todo tools**: `write_todo` / `edit_todo` back a per-session `todos` row,
  with a turn-counted nudge when work is left unresolved.
- **Command queue**: server-run slash commands invoked during a busy session
  queue on the session and drain when the stream ends, announced by hidden
  command chips.
- **Directive prompt syntax**: the interpreter moved from `$```…``` ` fences to
  fence-free `#eval`/`#end` and `#if`/`#elif`/`#else`/`#endif` directives, plus
  `readFile`/`fileExists`/`getVar`/`setVar` bindings.
- **Literal markdown and HTML**: stored content is verbatim (Tiptap's text
  escaping is patched off), raw HTML stays literal in the editor with a
  decoration preview, and the renderer sanitizes and preserves indentation and
  unknown tags.
- **Draft persistence everywhere**: composer, prompt, reminder, script, plan,
  and settings-form drafts autosave to local storage and are restored behind a
  confirmation dialog, with a page-close guard.
- **Scroll durability**: per-session scroll positions persist across sessions,
  window slides converge back onto the anchor row, version switches hold
  position and cross-fade, and message rows clamp to grow-only heights.
- **Non-heuristic shell interactivity**: the sidecar probes `/proc` for a
  process blocked in `read(2)` on a pty instead of guessing, driving terminal
  auto-expansion.

The themes added by the recent backend rework are:

- **A table per unbounded domain**: prompts, reminders, external MCP servers
  and their discovered tools, model providers, and API keys were lifted out of
  the `settings` and `agents` documents into their own tables (`prompts`,
  `reminders`, `mcpServers`, `mcpTools`, `modelProviders`, `credentials`), each
  ordered by an explicit `order` column. Settings and agent docs are now small
  and stable.
- **Hot state off the session doc**: environment, tool approvals, reminder
  state, the command queue, token usage, and the request log moved to a
  `sessionState` side table, so a session subscription no longer churns on
  every stream write. The provider request/response log is a storage blob, not
  an inline field.
- **Credentials never leave the server**: API keys live in a `credentials`
  table keyed by `(ownerId, scope, ref)`. No public query returns one; the
  settings UI writes keys and reads only presence.
- **Projected queries**: `sessions.list`, `userSessions.list`, and
  `agents.list` return purpose-built rows instead of whole documents, so the
  sidebar never ships another member's settings or a session's workspace path,
  mode, and model to every participant.
- **Interned appearances**: a message's look (custom CSS + theme snapshot) is
  hashed and stored once in an `appearances` table. `senderSnapshot` became
  three denormalized fields — `senderName`, `senderAvatarId`, `appearanceId`.
- **Caps on everything writable**: `packages/core/src/limits.ts` defines a cap
  for every field a user, model, or third-party service can grow, and
  `limitError()` renders every violation the same way. Oversized sends are
  split across segment rows; oversized single parts are rejected.
- **Typed to the edges**: the remaining `v.any()` fields (message `extra`,
  agent tools, token usage, the settings patch) now have real validators.
- **User shell commands**: a message beginning with `$ ` runs in the bound
  workspace as a shell tool call on the _user's own_ message, streamed by a
  self-rescheduling runner action, with the agent turn reserved only once the
  command settles.
- **Origin-aware auth and CORS**: a shared `origins.ts` decides trusted origins
  for both Better Auth and the HTTP-action CORS layer, and the runner passes
  public origins to the backend, which makes an HTTPS reverse proxy a supported
  deployment (`docs/https.md`).
- **MCP transport negotiation**: external MCP servers default to `auto`; the
  sidecar dials Streamable HTTP then SSE and caches the winner per URL.

## Runtime Topology

```mermaid
flowchart LR
  Browser[Browser / React / Vite] --> ConvexClient[Convex React client]
  Browser --> Auth[Better Auth UI/API]
  Auth --> ConvexHTTP[Convex HTTP actions]
  ConvexClient --> Convex[Self-hosted Convex backend]
  ConvexHTTP --> Convex
  Convex --> DB[(Convex tables)]
  Convex --> Storage[(Convex storage)]
  Convex --> Providers[AI providers]
  Convex <-->|HTTP + SSE| Sidecar[Local Node/Hono sidecar]
  Sidecar --> BuiltinMCP[Builtin MCP tools]
  Sidecar --> ExternalMCP[External MCP servers]
  Sidecar --> Shell[PTY shell job registry]
  Sidecar --> Workspace[Workspace files/checkpoints]
  Sidecar --> IO[Image and agent I/O]
```

Default local ports (all now configurable):

- `4173`: production preview frontend (`FRONTEND_PORT`)
- `5173`: Vite dev frontend
- `3210`: self-hosted Convex backend (`CONVEX_PORT`)
- `3211`: Convex HTTP actions and auth site (`CONVEX_SITE_PORT`)
- `3212`: sidecar and builtin MCP server (`SIDECAR_PORT`)
- `6791`: optional local Convex dashboard in dev mode

`./start.sh` and `./dev.sh` delegate to `bun scripts/runner.ts`, whose
implementation is split across `scripts/runner/` (config, ports, binaries,
processes, Convex orchestration, build cache, logs). The runner loads
`.env.local` if present, prepares local generated state under `.data`, frees
the required ports unless told not to, starts the sidecar, starts the
self-hosted Convex backend, configures Convex environment variables, deploys or
starts Convex functions, and starts either Vite dev or Vite preview. Before the
frontend starts, it reads the durable schema-release state from the currently
deployed functions. A completed current release gets one strict deploy. A new
or interrupted release deploys an isolated function copy with schema validation
disabled, runs only pending release migrations, restores the tracked strict
schema, and marks the release complete. Startup aborts before serving the
frontend if any phase fails; migration failures also trigger a best-effort
strict deploy. Raw child-process logs go to `.data/logs`. The sidecar binds to
`127.0.0.1`.

The runner distinguishes **where the backend listens** from **what a browser
talks to**, which is what makes a TLS-terminating reverse proxy work:

- `browserOrigins(config)` derives the public frontend / backend / site
  origins. Both modes use `FRONTEND_URL` when set. Dev uses localhost for the
  Convex endpoints. `start` mode uses `CONVEX_SELF_HOSTED_URL` and
  `CONVEX_SITE_URL`.
- The backend is launched with `--interface`, `--port`, `--site-proxy-port`,
  plus `--convex-origin` and `--convex-site`, so generated storage links and
  the JWT issuer point at the public origins rather than the bind address.
- The listeners default to loopback. LAN sharing changes their default to
  `0.0.0.0`. In `start` mode, a configured frontend or Convex URL outside the
  local network disables LAN sharing, including the desktop switch.
  `CONVEX_INTERFACE` and `FRONTEND_HOST` still take precedence. Vite starts
  with `--strictPort`.
- The Convex CLI and health checks use `convexInternalUrl`
  (`http://127.0.0.1:<CONVEX_PORT>`), never the public origin.

`docs/https.md` documents the supported deployment shapes: a Caddy reverse
proxy with automatic Let's Encrypt certificates (with and without a domain),
and an SSH-tunnel alternative. `docs/searxng.md` covers the web-search backend.
`DISABLE_SIGNUP=true` closes registration once the first (admin) account
exists.

`convex.json` remains at the repository root and points Convex at
`packages/convex/src`, allowing the backend source to live inside the
workspace while Convex still finds its root configuration.

## Technology Stack

The project is TypeScript-first and Bun-first:

- Bun for package management, scripts, tests, sidecar bundling, and workspace
  orchestration
- React 19, Vite, Wouter, and Tailwind CSS v4 for the frontend
- Base UI for headless UI primitives, plus `vaul-base` (a Base UI dialog based
  drawer, locally patched) for mobile drawers
- Convex for realtime queries/mutations/actions, storage, search indexes,
  crons, auth integration, and the self-hosted backend runtime
- Better Auth through `@convex-dev/better-auth`
- AI SDK v7 for model streaming, UI message streams, tools, reasoning, usage,
  warnings, and model-message conversion
- Provider integrations for Anthropic, DeepSeek, Mistral, OpenAI, OpenRouter,
  Ollama, and custom OpenAI-compatible endpoints
- Hono for the local sidecar HTTP API (with SSE streaming for shell jobs)
- MCP SDK for builtin sidecar tools and external MCP client connections
- Tiptap 3 / ProseMirror, React Markdown with the unified/remark/rehype stack,
  Shiki, KaTeX, Comlink workers, `virtua` (window-scroll virtualizer), Motion,
  dnd-kit, xterm, and `node-pty` for editing, rendering, highlighting, math,
  virtualization, animation, drag-and-drop, and terminal output
- React Hook Form for settings forms, `react-error-boundary` for the app-root
  and per-dialog error boundaries, Zod for the shared schemas in `core`
- `@convex-dev/migrations` for throwaway local data migrations

## Source Layout

Important areas:

- `packages/client/src/App.tsx`: top-level app routing and auth/profile gates
- `packages/client/src/providers`: Convex/Better Auth and font providers
- `packages/client/src/components/chat`: chat shell, sessions, sidebars,
  composer, messages, entities (agent/user settings), prompts, models, search,
  shortcuts, subagents, widgets, and workspace controls
- `packages/client/src/components/chat/widgets`: docked strip widgets
  (terminals, todos, sub-agents, tokens, and mode)
- `packages/client/src/components/ui`: shared UI primitives plus reusable
  code-editing, completion, Shiki code-block, drawer/sheet/dialog, fullscreen
  editor, sidebar, and control components
- `packages/client/src/components/markdown`: the markdown renderer and its
  node components (code, media, math, groups, mentions, anchors)
- `packages/client/src/hooks/chat`: Convex-backed chat hooks for sessions,
  messages, message windows, search, streams, sends, settings, tools,
  workspaces, sharing, compacting, editing, drafts, and terminals
- `packages/client/src/lib/chat`: pure client chat helpers, message/stream
  stores, command registry, message transforms, rows, window math, geometry,
  prompts, file mentions, session store, draft stores, scroll-position store,
  and tool output helpers
- `packages/client/src/lib/tiptap`: the shared editor kit, extensions
  (markdown, markdown clipboard, math, code editing, line breaks, block
  openers, snippet stops, reveal-insert, interpreter input), the two-layer
  `highlight.ts` plugin factory, and decorations (html, math, interpreter,
  shell, mention, quoted text)
- `packages/client/src/lib/markdown`: remark/rehype pipeline, HTML scanning,
  sanitizer schema, and formatting helpers
- `packages/client/src/lib/scroller.ts` and `scroll-target.ts`: the follow /
  lock / into-view scroll engine over either an element or the window
- `packages/convex/src`: Convex schema, public functions, internal functions,
  validators, auth wrappers, crons, actions, and model logic. Table-backed
  domains each get a thin public module: `prompts.ts`, `reminders.ts`,
  `providers.ts`, `mcp.ts`, `appearances.ts`, alongside `chat.ts`,
  `sessions.ts`, `agents.ts`, `settings.ts`, and the rest. `origins.ts` holds
  the origin rules shared by auth and the CORS layer.
- `packages/convex/src/model`: backend business logic split by domain.
  Note the two-level split for prompts and providers: `model/prompts.ts` and
  `model/provider/connections.ts` own the _rows_, while `model/prompt/*` and
  `model/provider/*` own prompt merging/markers/snapshots and provider
  construction/options/caching.
- `packages/convex/src/actions`: Node actions for streams, sessions,
  workspace I/O, terminals, messages, MCP discovery, the user-shell runner,
  and import/export
- `packages/core/src`: shared types, tool descriptions, file mention parsing,
  prompt interpreter (parse/evaluate/env/guide), context block helpers,
  byte-budget constants (`const.ts`), write caps (`limits.ts`) and their
  message renderer (`limit-errors.ts`), the `$ <command>` shell prefix parser
  (`shell/command.ts`), display-name resolution (`utils/names.ts`), and
  workspace edit plus link-snapshot helpers (`workspace/`)
- `packages/sidecar/src`: local HTTP server (`main.ts`), builtin MCP tools and
  external MCP bridge (`mcp/`), PTY shell job registry, interactivity probe and
  SSE routes (`shell/`), prompt-eval file helper (`eval/`), and image/agent I/O
  (`io/`)
- `tests`: Bun tests split into `ai`, `auth`, `chat`, `client`, `core`,
  `markdown`, `mcp`, and `server` suites

## Data Model

The schema is now 24 tables. The organising rule of the recent rework: any
field that can grow without bound, or that is rewritten on every stream tick,
gets its own table rather than living inside a document that something
subscribes to.

**Identity and configuration**

- `users`: Better Auth subject plus application role
- `settings`: user-owned profile and preferences only — display name, avatar,
  auto-title behavior and title model, send/grouping preferences, avatar size,
  fonts and layout sizing, web search instances, theme mode, recent
  model/agent/reasoning/workspace selections, and the overridable presentation
  fields. Prompts, reminders, providers, MCP servers, and API keys are no
  longer here.
- `agents`: user-owned agents with `promptOrder` (refs into the `prompts`
  table), `libraryReminderIds`, enabled tool names,
  context settings, sharing
  and masking behavior, auto-approve rules, spawnable sub-agent policy, and
  their own copy of the overridable fields (agent overrides user)
- `prompts`: one row per prompt, scoped `own` | `library` |
  `compaction` | `impersonation`, owned by a user and optionally attached to an
  agent, carrying an `order` and the `item`. Only the `own` scope accepts
  history/system markers; operation scopes contain plain prompts.
  Indexed `by_ownerId_scope_order` and `by_agentId_scope_order`.
- `reminders`: the same shape for interval reminders, scoped `own` | `library`
- `mcpServers` / `mcpTools`: an external MCP server (client-generated `key`
  stable across renames, label, URL, transport, enabled flag, order) and its
  discovered tools as separate rows (name, description, user
  `descriptionOverride`, raw `inputSchema` string, order)
- `modelProviders`: a provider (`key` such as `ollama`, optional `baseURL`,
  enabled flag, model list, order) **without** its API key. Every model entry
  carries its own reasoning capabilities, extra request parameters, and
  optional inference parameters.
- `credentials`: API keys, keyed `(ownerId, scope, ref)` where scope is
  `provider` | `mcp` and `ref` is the provider/server `key`. Never returned by
  any public query.
- `editorScripts`: user-defined text-editing scripts with icon, pinning, and
  explicit owner ordering
- `avatars`: full and thumbnail avatar storage ids
- `appearances`: an interned message look — the SHA-256 `hash` of its
  `css` + `theme` snapshot, indexed `by_hash`

**Sessions**

- `sessions`: the stable half of conversation state — owner, title, active
  agent, the session-owned selected `model` entry and `reasoningEffort`, mode,
  session settings, workspace binding
  (`workspaceId`, `label`, `path`), optional `parent` link marking a sub-agent
  child, and activity previews (`lastMessagePreview` plus
  `firstMessagePreview` as the title fallback). Indexed by owner and by
  `parent.sessionId`.
- `sessionState`: the hot half, split off precisely because every field here is
  rewritten during a turn — `environment`, `toolApprovals`, the provider-step
  `stepCount`, `reminderState`, `commandQueue`, cumulative `usage`, and `log`
  (a storage id holding the last provider request/response body). Created
  lazily on first write.
- `scheduledEvents`: durable, one-shot session work keyed by
  `(sessionId, dedupeKey)`. Each row stores its trigger, action, exact target
  stream (when applicable), announcing command-chip message id, and optional
  Convex scheduler job id. The current trigger variants are wall-clock time
  and stream termination; the current actions are graceful stream stop and
  post-turn compaction.
- `userSessions`: per-user session membership/list rows for owners and shared
  members; denormalizes title and activity for listing and search, holds the
  user's last send time for slow mode, and carries `hidden` (sub-agent child
  sessions) and `userHidden` (manually hidden by the user)
- `sessionShares`: hashed invite tokens with revocation
- `sessionAgents`: links agents into sessions
- `sessionCache`: per-`(session, agent)` frozen request prefix — the evaluated
  invoke prompt items, the cached tool manifest shape, and a capture timestamp.
  Also indexed `by_agentId` so deleting an agent cleans up its snapshots.
- `plans`: per-session plan document with draft/approved status, a dirty flag
  for manual user edits, and an update timestamp
- `todos`: per-session todo list — items with `pending`/`in_progress`/
  `completed` status, plus the session `stepCount` at the last write or nudge
- `typing`: expiring per-user typing indicator rows
- `shellJobs`: a background shell job that outlived its tool call — the
  session and agent it reports back to, the sidecar job id and command,
  the scrollback carried across watcher windows, a watcher heartbeat, and the
  scheduled watcher's id

**Messages**

- `messages`: one row per logical turn — sender identity, role, status,
  the denormalized sender fields `senderName` / `senderAvatarId` /
  `appearanceId`, optional `type` (`summary`, `reminder`, `todo`, `workspace`,
  `command`, `mode`), `hidden`, a typed `extra` payload (a discriminated union
  over the note types, no longer `v.any()`), context eligibility,
  `selectedVersion`, `versionCount`, an optional logical summary boundary, and
  denormalized whole-turn metadata for the selected version. **No content
  lives here.**
- `messageContents`: the content side table. One row per
  `(messageId, version, segmentIndex)` holding UI-message `parts`, a
  per-segment metadata slice, per-segment `searchText`, denormalized
  `sessionId` for the search filter, and the same sender identity fields on
  segment 0 only. Versions are 1-based; segment indexes are 0-based and may
  have gaps after part deletion (rows are deleted when emptied, never
  renumbered). Indexed by `by_messageId_version_segment`; full-text
  `search_contents` over `searchText` filtered by `sessionId`.
- `streams`: durable in-flight agent turns with lease, operation
  (invoke/compact/impersonate/retry), mode, blocking flag, retry state,
  debounce `fireAt`, graceful timeout state, fixed-boundary compaction state,
  follow-up and report suppression, optional instructions, context boundary,
  `processingMessageId`, and `processingContentId` (the active segment row)
- `attachments`: user-uploaded or AI-generated files in Convex storage
- `offloadedOutputs`: storage tracking rows for large tool outputs

Search indexes exist for message content segments and per-user session titles.
Important query indexes support session membership, sub-agent children, active
streams, message windows, content-segment lookup, sender and message-type
filtering, stream leases, attachments, avatars, agent links, and the
`(owner, scope, order)` ordering of every configuration table.

Schema validation is on in the tracked source. Release migrations and their
durable boot state are retained so installs may skip application versions.

## Write Caps

Convex documents are capped at 1MB, and most of the growing fields in this app
are filled by a user, a model, or a third-party server. Every such field now has
an explicit cap.

`packages/core/src/limits.ts` is the single list — prompts and reminders per
scope and their content/name lengths, MCP servers, tools per server, schema and
description lengths, providers and models, web search instances, environment
keys and total bytes, approval patterns and paths, todo items and content, plan
content, custom CSS, and the two message byte caps (`MAX_SEGMENT_BYTES` at
768KB per content row, `MAX_MESSAGE_PART_BYTES` at 512KB per part).

`packages/core/src/limit-errors.ts` turns a key into the one message the whole
app uses: `"<Subject> limit exceeded (max: <n> [unit])"`, plus an optional hint
for model-facing caps. A `MAX_*` constant with no `limitError` key is an
unenforced cap, which makes the omission visible.

`packages/convex/src/model/caps.ts` holds the assertions the write paths call.
The enforcement policy differs by kind:

- **Reject** what cannot be made to fit: an oversized single part, a single-row
  write that exceeds one segment, an over-cap prompt, plan, or todo.
- **Split** what can: an over-budget send is fanned across segment rows by
  `splitParts`, which never splits inside a part.
- **Clamp** what a third party produced: discovered MCP tool metadata, and
  workspace file-link snapshots (re-clamped server-side, since the client
  computed them).
- **Drop silently** where failing would be worse than truncating: appending to
  a remembered approval list past its cap, because the user already approved
  the tool at that point.

## Auth and Roles

Authentication uses Better Auth backed by Convex. The backend wraps public
queries and mutations with `authQuery` and `authMutation` in
`packages/convex/src/functions.ts`.

On mutation, the wrapper creates the application `users` row if it does not
exist yet. The first user becomes `admin`; later users become regular `user`
accounts. Roles are ordered (`user` < `moderator` < `admin`) and compared
through `minRole`, so privilege checks are threshold checks rather than
equality. Admin level is required for local workspace operations, workspace
and plan tool access, and answering tool approvals.

The session access model is separate from global roles:

- Global roles decide whether a user can perform privileged local operations.
- `userSessions` decides whether a user can see or participate in a session.
- Only session owners can mutate owner-controlled session settings such as
  title, active agent, workspace binding, sharing, disabling, and removal.

`DISABLE_SIGNUP=true` closes registration (both the Better Auth option and the
public query the login form reads), which is the documented step after the
first admin account exists.

Origin handling is centralized in `packages/convex/src/origins.ts` and shared
by the Better Auth handler and the HTTP-action CORS layer:

- `frontendUrl()` and `siteUrl(requestUrl)` resolve the configured public
  origins, preferring a configured non-loopback `SITE_URL` over the request's
  own origin — which is what lets auth work behind a proxy.
- `isAllowedOrigin(origin, requestUrl)` allows the configured frontend origin
  and site URL, plus another port of the same host when the deployment is on a
  loopback/`.local`/RFC1918 address.
- HTTP actions answer with `Access-Control-Allow-Origin` only for an allowed
  origin, always send `Vary: Origin`, and send no CORS headers at all for a
  same-origin request that carries no `Origin` header.

## Sessions and Collaboration

Sessions are owned by one user but can be shared with other authenticated
users. Sharing creates a revocable random token whose SHA-256 hash is stored
in `sessionShares`. Redeeming a valid token inserts a `userSessions` row with
role `member`.

Session listing queries `userSessions` rather than `sessions` so the sidebar
contains both owned and shared sessions, and skips rows flagged `hidden`
(sub-agent children) or `userHidden`. Session rows include participants from
both `userSessions` and `sessionAgents`, giving the UI enough data to render
humans and linked agents without querying each row separately.

Queries that many clients subscribe to are **projected**, not returned whole:

- `sessions.list` yields only `_id`, `_creationTime`, `title`,
  `activeAgentId`, `lastMessageAt`, `lastMessagePreview`,
  `firstMessagePreview`, `hidden`, and `participants`. Mode, session settings,
  the resolved model and the workspace path stay out of it.
- `userSessions.list` (the member list) yields `{ membership, name, avatarId }`
  per member — never another user's settings document.
- `agents.list` yields `{ _id, name, description, avatarId }` — no prompts,
  tools, CSS, theme, or sub-agent policy.

The full session document is fetched per-session by `sessions.get`; the hot
half is exposed through `sessions.getState`, which returns only the slice the
UI renders (`toolApprovals`, `usage`, and whether a request log exists).
`sessions.getLogUrls` resolves the stored log blob to a signed URL on demand.

Each session can have:

- one active agent and an independent model/reasoning selection; only the
  active agent's owner may change it, changing agents preserves it, and the
  resolved model metadata refreshes with that owner's provider list
- multiple linked agents
- one optional workspace binding, including its absolute path (exposed to
  prompts as `workDir`)
- a mode: `normal` or `plan`. The validator also declares `ask`, but nothing
  sets it yet: it is absent from the composer's `SESSION_MODES` cycle, and the
  write paths normalize anything that isn't `plan` to `undefined`;
  the mode can be toggled even in an empty chat
- per-session settings (disabled, slow mode, agent debounce, hand-off delay,
  passive send)
- expiring typing indicator rows so participants see who is writing
- a parent link, when the session is a background sub-agent child

and, in its `sessionState` row:

- tool approval state (capped, appended through `appendApprovals`, and cloned
  onto sub-agent children at spawn)
- mutable environment variables used by prompt interpolation (capped by key
  count and total bytes)
- the monotonic successful-provider-step clock and reminder injection state,
  the deferred command queue, cumulative token usage, and the storage id of
  the last provider request/response log

Disabling a session stops active streams and prevents new message sends or
agent invocations while preserving the data.

## Agents and Settings

Agents are user-owned entities with their own behavior and presentation:

- prompt ordering across own/library sources (`promptOrder`), with the
  prompt items themselves living in the `prompts` table
- own reminders (rows in `reminders`) and referenced library reminders
- model and reasoning overrides, plus model overrides for individual sub-agents
- enabled tool names (including the single `todo` and `plan` toggles)
- auto-approve rules for tools, shell command patterns, and literal path subtrees, merged into every
  session's approvals
- a spawnable sub-agent policy (`allow`/`deny` plus an agent id list)
- personal files, assigned skills, toolkit selections, and a memory bank
- display name, avatar, and sharing/masking rules for other participants

Presentation settings that exist at both the user and agent level go through a
single shared `overridableFields` validator: scroll mode, custom CSS, theme
snapshot, math mode, and chat width. (Plan prompts were dropped in favor of
injected mode notes; compaction and impersonation prompt sets left this
validator when prompts moved to their own table, and are now prompt _scopes_
that fall back to the owner's set when the agent defines no rows.) The
effective value is agent-overrides-user (not a table merge), and agents can
explicitly clear an override through an `unset` list.

User settings additionally hold display name, avatar, auto-title behavior and
title model, send/grouping preferences, avatar size, fonts and layout sizing,
web search instances, theme mode, and recent model/agent/reasoning/workspace
selections. Everything else that used to be embedded there is a table:
prompts, reminders, model providers, MCP servers and their tools, API keys,
and editor scripts.

The recent model and reasoning values are copied into each new top-level
session. Changing a session updates those defaults without rebinding any
existing session. Child sessions and duplicates copy their source session's
selection. In shared sessions, only the active agent's owner may change the
model or reasoning effort because provider credentials and model configuration
belong to that owner; other members see those controls read-only.

Provider settings support named API connections, eligible ChatGPT account
connections, local Ollama, and custom OpenAI-compatible endpoints. Users can
discover models on supported connections or enter them manually. See the
[provider registry](packages/convex/src/model/provider/known.ts).

Inference parameters, context window, output cap, and the context trimming
option are stored on provider model entries. Provider defaults apply wherever
an optional parameter is disabled. Reasoning capability remains model metadata.
The chosen reasoning effort is copied into and edited on each session, subject
to the active agent's override. A configured context window can trigger
automatic compaction. Enabling context trimming uses a shorter history in place
of threshold-triggered compaction.

`model/prompts.ts` and `model/reminders.ts` own their rows and expose the same
surface: `list` / `listOwned` / `listForAgent`, `create` / `update` / `remove`,
`reorder`, `replaceScope` (a diff of an edited list onto existing rows — kept,
reordered, or dropped), `copyForAgent` for duplication, `removeForAgent` for
deletion, and `seed` for creation defaults. `resolveSets` resolves every scope a
stream needs in one pass, including the compaction/impersonation fallback to
the owner. A stale agent reference resolves to nothing on reads instead of
throwing, while writes still reject.

`model/provider/connections.ts` and `model/mcp/servers.ts` follow the same shape and return
**views** (`ModelProviderView`, `McpServerView`) that omit `apiKey` and carry a
`hasApiKey` flag instead; keys are written separately through
`credentials.set`, where an empty string clears the credential. Removing a
server or provider takes its tools and credential with it. MCP tool sets are
staged in the settings form and clamped on write; an absent tool set leaves the
discovered one alone, and an unchanged set is not rewritten.

The frontend uses React Hook Form schemas in user and agent settings
components, then persists normalized settings through Convex mutations. Form
values never hold `undefined` (which would leak the previously edited entity's
value); cleared overrides are sent as an explicit `unset` list. The agent form
has two halves that save separately: the agent patch (only fields the mutation
accepts) and the prompt/reminder scopes, which go to their own rows and never
into the agent patch. `useSettingsSave` runs a form's save one at a time and
distinguishes "apply" (persist, stay open) from "save" (persist, then close).

## Client Architecture

The top-level client path is:

```text
main.tsx
  -> ConvexClientProvider
    -> App
      -> LightboxProvider / Toaster
        -> AuthGate
          -> ProfileGate
            -> FontProvider
              -> Router / catch-all route
                -> ChatApp
                  -> AvatarUrlProvider / AttachmentUrlProvider
                    -> AppearanceProvider
                      -> Chat
```

The app root and each settings dialog are wrapped in error boundaries
(`components/ui/error-boundary.tsx`). `ErrorBoundary` resets on auth changes
and on caller-supplied keys; `DialogErrorBoundary` renders nothing and toasts
the message, for a dialog with no state worth preserving.

`Chat` is a small shell component. It reads stable shell state, wraps the
screen in `ChatSearchProvider`, renders the left/right sidebars, and chooses
between `EmptyChat` and `ChatSession`.

`ChatSession` installs a fresh `ChatMessagesProvider` and `StreamStoreProvider`
per active session. `ChatSessionContent` wires data and commands:

- send message
- stop stream
- edit message or an individual message part
- delete message/part ranges ("delete from here")
- retry an agent turn as a new version
- select older/newer turn versions
- compact, resume, impersonate, add assistant/system messages
- reset the session prompt/tool snapshot (`/eval`)
- toggle plan mode and manage the session plan
- invoke active agent manually
- open shortcuts dialog
- load workspace file index for `@path` mentions

`ChatSessionView` owns the active screen composition: the window-virtualized
`MessageList`, message highlight provider, history search dialog, prompt strip,
typing indicator, chat toolbar, sticky bottom behavior, dock visibility, the
sub-agent banner, tool approval picker, the docked widget strip (terminals,
todos, sub-agents), composer, stream warnings/errors, and keyboard inset
handling.

The sidebars are split into reusable `Sidebar` primitives: the left sidebar
holds new/join session, the session list, agent management, and user settings;
the right sidebar holds the active session panel, participant/agent controls,
search affordance, and a compact agent strip. On desktop a sidebar is an inline
collapsible panel; below the `lg` breakpoint it becomes a modal drawer.
Pinned/collapsed state is stored locally through
`packages/client/src/lib/ui-settings.ts`.

Message actions live in a row-aware context menu rather than a per-message
footer bar: right-clicking a rendered part group offers part-level edit and
delete plus range deletion, with menu state carrying `{segmentIndex,
partIndex}` addresses.

## Message Loading and Rendering

Messages are loaded through `useMessageWindow`, a bounded reactive window with
three modes:

- `live`: pinned to the newest messages
- `older`: shifted toward older history
- `newer`: shifted toward newer history, including search targets

The window is gated by **both row counts and byte budgets** (constants in
`packages/core/src/const.ts`): pages up to 128KB / 40 rows, a total window up
to 512KB / 160 rows. It exposes controls for loading older, loading newer,
returning to latest, and anchoring a window around a selected message — and
anchors can carry a `segmentIndex`, because the window is
**segment-granular**: a page may include only a slice of a huge turn's
segments at its edge.

Convex backs this with `messagesWindow`, which pages over
`messages.by_sessionId` and joins each turn with its selected-version segment
rows from `messageContents` outward from the anchor under the byte budget
(`joinSegmentsWithinBudget`). The message document itself counts toward the
budget, not just its segments. The join may stop mid-message, keeping the
anchor-side segment slice and setting per-message `hasOlderSegments` /
`hasNewerSegments`. The wire shape carries `segments[]` with per-segment
sizes; the client concatenates parts in `convertDoc`. Client-side window math
(`lib/chat/window-math.ts`) does the same segment-flattened byte walks when
trimming, so a boundary message can be reduced to a segment suffix.

When consecutive live windows overlap, `message-merge` retains older display
rows from the previous client store while accepting the new bounded Convex
result, and additionally unions boundary-message segment lists grow-only so
sealed segments stay visible as they slide out of the live query. On a version
mismatch (a retry happened), the incoming generation wins wholesale. The live
window itself is append-only — the head is never trimmed while pinned.

Message search uses Convex full-text search over
`messageContents.search_contents` (per-segment `searchText`, filtered by the
denormalized `sessionId`), post-filtered to each message's selected version.
Results carry the hit's `segmentIndex`, so selecting a result anchors the
window on the exact segment even inside a turn too large to load whole.

The client converts selected-version parts into AI SDK UI-message shapes and
syncs them into `createMessageStore`. The store stabilizes message objects,
metadata maps, row arrays, window metadata, and window controls; consumers
subscribe through `useSyncExternalStore` selectors so streaming patches do not
rerender unrelated rows.

Rows are derived in `packages/client/src/lib/chat/rows.ts`:

- `header` rows for sender/system metadata and leading reasoning
- `group` rows for renderable grouped message parts, built **per segment**
  with keys `g:${id}:s${segmentIndex}:${groupKey}` — intra-segment part
  indexing keeps keys stable when older segments are prepended during
  scroll-back
- `footer` rows for pending, error, duration, version switching, and
  end-of-message controls

The list itself renders through virtua's window-scroll `WindowVirtualizer`.
Message rows clamp to grow-only heights (only an explicit collapsible collapse
or a settled structural re-measure of a group row shrinks one) so streaming and
prepends do not cause viewport jumps. Nothing nests a second virtualizer or
`content-visibility` inside the list.

Scroll behavior is factored into hooks under `message-list/hooks`:

- `window-slide`: captures the first still-visible message before an
  older/newer page loads, then converges back onto it once the slide settles
- `version-hold` and `version-crossfade`: hold the scroll position when a
  loaded turn's selected version changes, and fade the swapped content in
  through a `data-*` attribute so React reconciliation cannot clobber it
- `seek`: aligns to an exact row (preferring a saved row key over the message)
- `message-reveal` and `stream-reveal`: bring resolved messages to the top of
  the viewport, and unlock auto-follow when a locally owned stream starts at
  the live tail
- `follow-edges`: reloads and settles at either end of the conversation
- `page-scroll`: Page Up/Down that pulls in the next window at the edges
- `scroll-persistence`: saves an anchor message, row key, offset and follow
  state per session in local storage and restores it on return

The `Scroller` (`lib/scroller.ts`) drives all of this over either an element or
the window. It runs an eased follow loop with a velocity cap and snap
threshold, releases on user scroll-up, re-engages when the user brings the
scroll back to the bottom, suppresses native scroll anchoring while it owns the
scroll, and supports a scroll-until-condition mode used by into-view reveals.

Rendering is split across message components for text, files, file links,
reasoning (with persisted think durations), summaries, tools, terminal output,
web fetch output, file changes, plan links, sub-agent reports, and large-output
loading. Consecutive groupable tool parts (`read_file`, `shell`, sub-agent
calls) are grouped into compact blocks, and file mutation parts render
sidecar-provided or approval-preview unified diffs. Markdown supports LaTeX
math — inline and standalone `$$…$$` display blocks — rendered through a
shared KaTeX cache, with the editor decoration and the remark plugin kept in
lockstep and the whole feature gated by the overridable `mathMode` setting.

## Message Versioning, Splitting, and Retry

A `messages` doc is a stable conversation position for one logical turn; all
mutable content lives in `messageContents` rows keyed
`(messageId, version, segmentIndex)`. Several previously distinct mechanisms
are the same primitive:

- **New message**: insert the doc plus a `(version 1, segment 0)` content row.
- **Splitting**: while streaming, when the active segment's serialized parts
  pass `MESSAGE_SPLIT_BUDGET_BYTES` (64KB), the segment is sealed (final
  parts, search text, metadata slice) and an empty
  `(same version, segmentIndex + 1)` row is appended; the stream's
  `processingContentId` moves to it. No new doc, no context-boundary change —
  compaction streams never split.
- **Retry**: append a `(versionCount + 1, segment 0)` row, select it, and
  stream into it. Because versions are turn-level, retrying a turn that had
  split into many segments works uniformly; the old generation's rows remain
  intact under the old version number and the footer version switcher flips
  between whole generations.
- **Editing**: editing a whole message collapses the selected version back to
  a single segment-0 row; editing one part writes only its segment row. Part
  addresses everywhere are `{segmentIndex, partIndex}` within the selected
  version.
- **Deletion**: `deleteMessageParts` takes explicit addresses plus an optional
  `from` address that the server expands across later segments (so "delete
  from here" works even when newer segments are not loaded client-side).
  Segment rows are deleted when emptied — leaving index gaps, never
  renumbering — and the whole doc is deleted when no selected-version row has
  parts, in which case the client evicts it from the store.

The doc mirrors selected-version state through denormalized fields:
`contextEligible`, the sender identity triple (`senderName`, `senderAvatarId`,
`appearanceId`), and `metadata`, where doc metadata is a
whole-turn accumulation over segments (`mergeSegmentMetadata`: summed
durations, unioned tool errors/warnings, last usage/error) and each segment
row keeps its own slice. Switching versions recomputes them. Version switching
is disabled while the session has an active stream.

Deleting a message deletes all content rows across versions and releases
offloaded tool-output blobs not referenced elsewhere. Post-generation message
evaluation is segment-scoped: it reads and rewrites exactly one
`(version, segmentIndex)` row.

## Composer, Commands, and the Command Queue

`ChatComposer` owns local editor state, staged files, command mode, send
behavior, silent sends, the active-agent/model popover, fullscreen editing,
draft persistence, and workspace file mention picker state. The editor itself is
lazy-loaded Tiptap built from the shared `editorKit()`, with Markdown
serialization, Shiki-backed code blocks, math and HTML decorations, placeholder
refresh logic, and decorations for workspace mentions. Because it mounts
asynchronously, it declines to take focus when a modal layer already covers the
composer.

Commands are registered in `packages/client/src/lib/chat/commands`:

- `/compact`
- `/resume`
- `/impersonate`
- `/assistant`
- `/system`
- `/plan`
- `/eval` (resets the session's frozen prompt/tool snapshot)
- `/new` or `/reset` (starts with fresh agent context in the same chat)
- `/timeout <duration>` (gracefully stops the active turn after bare seconds or
  an `s`, `m`, or `h` duration)
- `/autoCompact` (one-shot compaction after the active or next invoke turn)
- `/shortcuts`

Server commands can wait in the session's bounded `commandQueue`. The queue
drains when the stream ends. Manual compaction can also take over at a safe
step boundary during an active turn. `compact` and `impersonate` create transcript
messages and insert a hidden zero-part `command` chip. Each chip's `extra.status`
moves from `queued` to `ran` or `failed`. Resume has no
chip because its output continues an older assistant message. Eval has no chip
because it only invalidates the frozen prompt/tool snapshot; the invoking
client tracks queued eval completion by request ID and shows an environment
update toast. Client code filters legacy and current command chips out of
normal rendering paths.

`timeout` and `autoCompact` use the separate durable `scheduledEvents` engine,
not the idle-only command queue. Repeating either command replaces the prior
same-key event and directly marks its stored chip id as `cancelled`; it never
scans transcript messages. Deleting a scheduled command chip cancels its event.
A timeout is tied to the exact active stream and is cancelled if that turn
finishes first. Auto-compact fires after successful invoke completion, a fatal
invoke error, or a timeout, but is cancelled if the user manually stops the
invoke. Its compaction retries any provider failure up to three times with
backoff before giving up.

The command palette and the agent combobox score cmdk `keywords` rather than
the option's `value` (`lib/command-filter.ts`), so an opaque id can never
fuzzily match the search and two identically named entries rank identically
whatever their ids are.

Normal user sends can include typed attachments, pasted files, durable
attachment URLs, and `@path` mentions. Plain-text pastes at or above 16 KiB in
UTF-8 become `.txt` attachments before the editor parses them; the attachment
card can restore the paste inline. Converted paste drafts use IndexedDB so they
survive reloads without consuming localStorage. Staged uploads are cleaned up
when a send fails, and a failed first-message upload is restored into the newly
created session's composer for retry. Mention parsing is shared through
`packages/core`: paths with spaces use `@"path with spaces"`, escaped `@` signs are ignored, and markdown
rendering wraps detected mentions in a styled node. If the session has a
workspace, the client resolves file mentions once before sending, and the
message stores `file-link` parts with immutable file, directory, or binary
snapshots in addition to the text part. The client strips those snapshots from
normal query results, but provider history can still use them for stable
context.

Workspace file autocomplete is intentionally lazy: the flat file index loads
on first mention use, refreshes when a new mention starts, and is kept from
thrashing with a short rescan cooldown.

When the composer is empty and a session has an active agent, pressing Enter
can continue the latest agent turn. Shift+Enter sends normally, and
Ctrl/Cmd+Enter sends silently. In command mode, plain Enter runs the matched
command and Ctrl/Cmd+Enter runs it silently. Enter inserts a line break in
every editor, so block shorthands promote the current line rather than relying
on block-start input rules.

## Agent Shell Reports

Background shell watchers persist in Convex, while live job tracking belongs to
the sidecar process. In chats without a linked project folder, watchers use the
shared session ID as the workspace ID, matching the shell launch. Reports
resolve the original chat job number through the stored shell reference. If
tracking is lost, the report records the unknown exit status in the transcript
without interrupting or waking the agent. Reports appear at their chronological
position in the transcript and link to the original shell block when its saved
terminal contains the full output. Reports with unavailable output or diagnostics
keep their details in the transcript.

## User Shell Commands

A user message that starts with `$ ` runs in the bound workspace instead of
being sent as text. The prefix is parsed in `packages/core/src/shell/command.ts`
— `$` followed by whitespace and at least one non-space character, matched only
at the start of the message so later lines (heredocs) survive verbatim, math and
interpreter blocks are untouched, and `\$ ` is an escape that `sendMessage`
unescapes back into ordinary text. `shellCommandRange` returns the command's
offsets so the client can decorate it.

In the composer, `ShellHighlight` (built on the shared two-layer
`highlightPlugin`) renders the invocation in monospace with a muted prefix
synchronously, then overlays Shiki bash token colors on a debounce.

Server-side, `sendMessage` detects the prefix and delegates to
`model/chat/shell.ts` (`runShellCommand`), which requires admin plus a bound
workspace, rejects attachments, and stores the command as a **shell tool part
on the user's own message** in `processing` status. The turn is bumped, the
activity preview is synthesized as `$ <command>`, and the runner action is
scheduled.

The runner is an internal Node action that outlives Convex's per-action time
limit by working in windows:

- `_beginUserShellWindow` claims the message, refreshes a heartbeat on the
  part, and returns what the runner needs — including how to pick up a job a
  previous window left running (`jobId`, terminal tail, offset).
- `_patchUserShell` streams the running job's output into the part as
  `preliminary`, returning false once the message is gone or settled so the
  runner stops.
- After `USER_SHELL_WINDOW_MS` (8 minutes) the runner schedules a fresh window
  and hands the still-running job over rather than settling it.
- `_finishUserShell` settles the part (or converts a runner failure into an
  `output-error`), marks the message `done` with its duration, and only then
  reserves the agent turn through `reserveOrDebounceTurn`, so the agent sees
  the output.
- `_reapUserShell` runs on a delay and releases a message whose runner never
  reported back — a stale heartbeat is the only signal that nobody is watching;
  otherwise it reschedules itself. Without this a crashed runner would leave
  the message permanently `processing` and immutable.

Only the command and its plain output reach the model (`toUserShellBlock`);
terminal scrollback never leaks into provider history, and `representMessage`
keeps the resolved shell block on a user message while still stripping raw tool
parts. On the client, `runningShellSender` reads the tail message to detect a
still-running command — a user command is not a stream, so it is the only
signal that the tail is growing on its own — and the scroll hooks take a plain
`active` boolean instead of the AI SDK `ChatStatus` so follow/reveal behave the
same for streams and user commands.

## Drafts and Local Persistence

Unsaved work is durable across reloads without touching the server:

- `composer-draft-store`: per-session composer text (plus a `@new-chat` key for
  the out-of-session composer), debounced, LRU-capped at 100 entries
- `editor-draft-store`: prompt, reminder, script, and plan editor values,
  capped at 50 entries
- `form-draft` / `prompt-draft` hooks: settings and prompt forms draft locally
  before being persisted
- `draft-restore`: queues stored drafts for confirmation one at a time and
  surfaces them through `DraftRestoreDialog`, so a restore never silently
  overwrites what is on screen; on form reset the draft is restored before the
  form is cleared
- `close-guard`: a `beforeunload` guard against accidental page closes
- `scroll-position-store`: per-session anchor message, segment, row key, pixel
  offset, and follow state
- `agent-editor-store`: which agent the settings editor has open, kept separate
  from the composer's picked agent (`settings.recentAgentId`) so editing one
  agent never switches the one the session talks to
- `view.ts` / `?view=` query parameter: a path of `name:value` segments
  describing what is open (settings tab, prompt, dialog), so dialogs and
  sub-views survive reload and back/forward
- `ui-settings.ts`: sidebar pinned/collapsed state and local display overrides

## Editors, Scripts, and Markdown

Editing is a shared subsystem rather than a one-off composer feature. Every
markdown editor is built from `editorKit()`, which composes the StarterKit,
Shiki code blocks, line-break behavior, block openers, math and HTML
decorations, reveal-insert, the Markdown clipboard, and optional
tables/placeholder.

- `CodeBlockShiki`: Shiki-backed code block rendering with line-number
  support, optional gutters, aliases, custom themes, and Markdown rendering
  hooks
- `CodeEdit`: Tiptap keyboard behavior for Tab/Shift-Tab indentation, newline
  indentation rules, bracket/quote pairing, pair deletion, line insertion, and
  line-number-aware backspace handling
- `CodeEditor`: a standalone one-block code editor used for JavaScript scripts
  and CSS settings fields
- `useCodeCompletion`: context-aware providers with source-offset edit ranges,
  Fuse matching, literal insertion, snippets, Ctrl+Space, keyboard navigation,
  and viewport-aware suggestions/signature hints. JavaScript code editors
  lazily load Acorn analysis for local bindings, lexical scope, helper argument
  values, and active parameters. Prompt editors use the same JavaScript provider
  within individual interpreter code regions, offering environment names,
  region-local bindings, signatures, and configured argument choices. Recursive
  field metadata completes inline object keys and values, filters existing
  sibling keys, and shows active field descriptions. Object and key insertions
  retrigger completion while preserving enclosing snippet tab stops.
- `snippet-stops`: multi-stop snippet insertion for completions
- `reveal-insert`: scrolls a below-caret insertion into view without ever
  touching window scroll
- `FullscreenEditor`: promotes any of these editors to a fullscreen surface
  with its own toolbar, restoring focus to the composer on exit
- `MarkdownClipboard`: copying writes Markdown rather than plain text, so
  formatting survives leaving the editor; an in-app paste replays the original
  ProseMirror slice instead of re-parsing the Markdown
- `highlight.ts`: the two-layer decoration plugin (synchronous syntax layer so
  typing never lags the monospace font, debounced Shiki color layer) shared by
  the interpreter and shell highlighters

Content is stored **literally**. Tiptap's text escaping is patched off, so what
the user typed is what is persisted; making it render safely is the renderer's
job. Raw HTML stays literal in the editor and is previewed through
`HtmlDecoration` (the same model as math). The rendering pipeline scans text
runs for complete HTML elements (`html-scan`), escapes unknown tags, sanitizes
through a `rehype-sanitize` schema extended with the custom `md-*` nodes, and
restores line indentation that the mdast→hast conversion would otherwise eat.

Editor scripts are user-owned text transforms stored in `editorScripts`. A
script receives `text`, `paragraph`, `message`, and the Tiptap `editor`; it
can return a string to replace the selection or call `replace(scope, value)`
with `selection`, `paragraph`, `message`, `toEnd`, or `toStart`; omitting the
value or passing an empty string deletes the targeted content. Scripts can be
pinned to the bubble toolbar, reordered in the script manager, and edited in a
JavaScript `CodeEditor` with completions for helper
names and variables. The message context menu also opens the script manager,
including on read-only messages; the bubble toolbar has no built-in Delete action.

Prompt content editing uses `PromptContentEditor`, a Tiptap Markdown editor
with normal Markdown blocks plus interpreter directives, highlighted and
completed inline. "Changed?" checks compare against a round-trip baseline taken
from `transaction.before`, never against the stored string, so serializer
normalization is not mistaken for a user edit.

Chat selections support multi-quote replies and AI rewording. Rewording uses
the selected transcript text and applies a replacement when the source still
matches. Users can preview the result before applying it.

## Backend Entry Points and Model Layer

Convex public modules such as `chat.ts`, `sessions.ts`, `agents.ts`,
`settings.ts`, `prompts.ts`, `reminders.ts`, `providers.ts`, `mcp.ts`,
`appearances.ts`, `plans.ts`, `todos.ts`, `subagents.ts`, `streams.ts`,
`editorScripts.ts`, `attachments.ts`, `tools.ts`, and `users.ts` are
intentionally thin. Most business logic lives in `packages/convex/src/model`.

Key backend domains:

- `model/chat`: message sends, user shell commands, command invocation and
  queueing, stream reservation, queries/windowing, search, approvals, controls,
  scheduled-command dispatch, starters, identities, retry/version selection,
  injected notes, reminders, and segment-scoped evaluation
- `model/scheduledEvents`: indexed one-shot event replacement, consumption,
  failure, chip updates, scheduler cancellation, and session/message cleanup
- `model/session`: session creation/listing/update/removal, the `sessionState`
  side table, memberships, sharing, workspace metadata, the denormalized active
  model, title generation, archive import/export, session agents, request logs,
  and the prompt/tool snapshot cache
- `model/prompts`, `model/reminders`, `model/provider/connections`, `model/mcp/servers`,
  `model/credentials`, `model/appearances`: the row-owning halves of the
  configuration tables
- `model/caps`: the assertion helpers that enforce `core/limits.ts` on every
  write path
- `model/stream`: lifecycle (claim/patch/continue/complete/fail/stop),
  reads/history, retries, transformers, usage accounting, reasoning durations,
  generated files, tool-output offloading, and sub-agent spawn/report handling
- `model/messageContents`: turn/content-row insertion, segment append and
  sealing, version add/select, segment-scoped patching, finalization, metadata
  accumulation, cleanup, and selected-version joins (`withParts`)
- `model/plans` and `model/todos`: the plan document and todo list lifecycles
- `model/subagent`: child session listing, live watch views, and token usage
- `model/agent`: agent archives and spawnable sub-agent resolution
- `model/provider`: model listing, provider credential lookup, provider
  construction, reasoning options, penalties, custom endpoints, and prompt
  cache breakpoints
- `model/prompt`: prompt merging, markers, compaction/impersonation prompts,
  message-history placement, and snapshot planning
- `model/tool`: the tool manifest, tool construction, shell adapters, file
  tools, plan/todo/task tools, MCP wrappers, tool-call repair, and
  model-output normalization
- `model/attachments`, `model/avatars`, `model/settings`, `model/users`,
  `model/editorScripts`, `model/typing`, `model/context`, and `model/sidecar`:
  supporting domains

`migrations.ts` holds the `@convex-dev/migrations` runner and stable internal
endpoints for boot coordination. The pre-release schema baseline is 51. The
release migration list in `model/migrations/release.ts` and the public manifest
in `packages/core/src/migration-version.ts` are empty.
A singleton
`releaseState` document records the last strictly completed version and any
in-progress target. This lets ordinary boots avoid disabling validation, lets
interrupted or skipped releases resume, and rejects an application older than
the database. `_applyRelease` skips completed entries and returns only a compact
applied count. Completion is recorded only after the tracked strict schema
deploy succeeds. The one-off pre-release migrations and their compatibility
helpers have been removed, including the toolkit rename migration after test data
was migrated to baseline 34. Baseline 15 stores home authority only in `agentHomes`
and requires `homeId` on skill assignments. The local test database was normalized
with a temporary migration: six agent records were cleaned, all eight home records
were preserved, and three regenerable session caches were cleared. Strict schema
deployment succeeded, the temporary endpoint was removed, and the release marker
is complete at version 15. A snapshot of the normalized database is saved at
`.data/backups/baseline-15-normalized.zip`. Other development databases still need
normalization before strict deployment; bumping the baseline alone does not
transform stored documents.

## Message Send Flow

`sendMessage` performs the main user-message mutation:

1. Require session membership and an enabled session.
2. Allow only non-blocking active streams; enforce slow mode when configured.
3. Validate staged attachments and reject an empty send.
4. Insert starter prompts if needed, then inject any hidden notes that are due
   (interval reminders, todo nudges).
5. If the content parses as a `$ <command>` shell invocation, hand off to
   `runShellCommand` and return; otherwise unescape a `\$ ` prefix.
6. Match pre-resolved workspace file snapshots to parsed `@path` mentions
   (re-clamping each snapshot server-side rather than trusting the client), and
   pick up a dirty plan link.
7. Build message parts from attachments, file links, and text.
8. Resolve sender identity — display name, avatar id, and an interned
   appearance id.
9. Insert a completed `messages` doc plus its version-1 content rows with
   per-segment `searchText`. A send larger than the split budget is fanned out
   across several segment rows on insert; a single part larger than
   `MAX_MESSAGE_PART_BYTES` is rejected outright.
10. Attach staged uploads to the message.
11. Schedule message interpolation per segment if text contains dynamic markers.
12. Sync latest activity onto `sessions` and all `userSessions` rows, and
    record the sender's last send time for slow mode.
13. `reserveOrDebounceTurn` reserves an agent stream if the send is not silent
    and an active agent is available, reschedules a pending debounced stream if
    one is already waiting, and otherwise schedules title generation. The
    stream's actual processing message is created lazily on claim. Titles are
    generated non-heuristically and always fall back to a truncation of the
    first message (`firstMessagePreview`).

Manual agent invocation, compaction, impersonation, resume, and retry all
reserve streams through the same durable stream machinery with different
operations.

## Stream Lifecycle

Agent turns are represented by `streams` rows, a processing `messages` doc,
and the active `messageContents` segment row (`processingContentId`). This
makes in-flight work visible to the client and recoverable enough for
stopping, provider retries, approval, turn-version retries, and stale-lease
pruning.

The stream action flow is:

1. `_claim` marks the stream as `streaming`, refreshes the lease, computes or
   preserves the context boundary, and may recreate the processing message so
   ordering stays correct. A turn is only "fresh" (boundary recomputable) when
   its active row is an empty segment 0 — a post-split empty segment never
   moves the boundary.
2. `prepare` loads stream context and builds an operation plan: it resolves the
   tool manifest and the invoke prompt items, evaluating through the sidecar
   interpreter only what the `sessionCache` snapshot does not already have,
   then resolves provider credentials/options and builds the live tool set from
   the manifest.
3. `consumeProviderStep` calls AI SDK `streamText`, reads the UI-message
   stream, patches the active segment row at a throttled interval, tracks
   timings, reasoning durations and warnings, and offloads large payloads.
   A watchdog polls stream status and aborts the provider call when the user
   stops the turn.
4. Every successfully completed invoke step advances `sessionState.stepCount`.
   When the stream can safely continue, `_recordStep` also injects unannounced
   mode changes and due configured/todo reminders as hidden transcript notes.
   Final or parked steps advance the clock but defer injection.
5. Between steps, `_continue` consumes those notes like any other interjection:
   it finalizes the current processing message, rolls onto a new one whose
   boundary includes the notes, and lets the next provider request see them.
   It performs the same rollover for newer user messages; over-cap output is
   instead sealed into a new segment on the same processing doc.
6. `task` calls spawn background children and settle immediately with a start
   acknowledgement. Pending tool approvals park the relevant work and surface
   review controls. Child requests are routed to the parent chat.
7. The stream either completes, continues for another tool step, pauses for
   approval, schedules a provider-rate-limit retry, or fails with sanitized
   metadata — writing error/usage metadata to both the segment row and the
   doc's accumulated metadata.
8. Stream-terminal hooks cancel obsolete timeout events and dispatch an armed
   auto-compaction. A successful source invoke defers its ordinary follow-up
   until compaction succeeds; a fatal source invoke compacts without creating a
   follow-up. A timed-out invoke also compacts without a follow-up, while a
   manually stopped invoke cancels its pending auto-compaction.

Important stream behavior:

- `PATCH_INTERVAL_MS` throttles segment patches; splitting caps each patched
  document at ~64KB so realtime writes stay small.
- Provider tool stepping is bounded by `MAX_STEPS`.
- Leases expire and are pruned if a stream is abandoned; approval waits use a
  longer lease.
- Stopped streams finalize the turn, preserve retry errors, kill foreground
  shell jobs, and remove the stream row.
- Timed stops are graceful: an in-flight provider/tool step may finish, then
  the engine stops atomically before another step, retry, approval park, or
  action handoff. Pending, retrying, and parked streams stop immediately. If
  the completed step naturally ends the whole turn, it completes normally.
- Completed invoke streams update activity, schedule title generation, drain
  the session's command queue, and may reserve a follow-up turn if a user
  message arrived during the previous agent response (suppressible via
  `suppressFollowUp`).
- Completed retry streams update activity and title only when the retried
  turn is still the newest session message.
- Resuming an agent message reuses the previous agent sender and processing
  message; retrying appends and selects a new version on the same turn and
  suppresses automatic follow-ups.
- Provider history includes the in-progress processing turn for `invoke` and
  `retry` streams when it has any content across its segments (`withParts`
  concatenates them), preserving approved tool calls across retry/continue
  steps and across segment boundaries.
- Auto-compaction records the source turn's logical boundary on its summary,
  so user messages arriving after that source remain after the summary even
  though the summary row itself is created later. Failed or stopped compaction
  is demoted and schedules nothing further.
- Context-window compaction can summarize at a safe step boundary and resume
  the interrupted turn with the summary in context. The same handoff supports
  a manual compaction request during an active turn.

## Prompt and Tool Snapshotting

The provider request prefix is frozen per `(session, agent)` in `sessionCache`:

- `items`: the evaluated invoke prompt items. Dynamic prompt code runs once;
  `getVar()` inside a frozen prompt therefore reads the environment as of
  capture time.
- `tools`: the native provider tool definitions and their initial manifest.
- `effectiveTools`: the current callable definitions and context, refreshed
  independently of the frozen provider prefix.

`planSnapshotEval` decides what still needs sidecar evaluation and how to
compose frozen and freshly evaluated items into the final request.
Live capability preparation resolves role, workspace, agent selection, MCP,
skills, and mode. It records capability changes as transcript notes. An added
or changed tool can be used through `exec` and discovered with `info`. Calls
through a cached native definition still require current authorization. `/eval`
resets the frozen prompt/tool snapshot. Workspace and personal-folder changes
revoke applicable grants and append literal context notes.

On top of that, `applyPromptCaching` adds Anthropic `ephemeral` cache
breakpoints: the system prompt is folded into the first message with a
breakpoint, and the last two messages get trailing breakpoints. Plan mode is
enforced inside tool closures rather than by omitting tools, so flipping modes
never changes the frozen tool shape.

### Provider Cache IDs

Automatic cache routing uses the session ID until a request from a different
agent resolves a cache ID. At that first switch, `sessionState.cacheId` preserves
the previous prefix as the baseline. Requests with the baseline prefix keep
the session ID. Each other prefix gets a stable SHA-256 hash of the session ID,
the rendered system prompt, the ordered prompts before history, and the
ordered tool definitions. Agents with identical prefixes share a key.
Conversation history and appended compaction or impersonation instructions
are outside the hash.

Use `{{cacheId}}` in provider Extra headers (for example,
`{"X-Cache-ID":"{{cacheId}}"}`) or model Extra parameters (for example,
`{"prompt_cache_key":"{{cacheId}}"}`). The request adapter expands the token
in configured string values, including nested JSON values, using one resolved
ID per request. Model discovery and detail lookups omit headers that contain
the token. Title generation uses `title:<sessionId>`.

The supported placeholder list in `packages/core/src/provider-placeholders.ts`
drives expansion, discovery filtering, and both settings help popovers. To add
a placeholder, list it there and supply its resolver from the inference callers
that have its value. Each resolver runs on demand at most once per request.
Unrecognized tokens remain literal.

The ChatGPT sign-in adapter sends the resolved ID as `prompt_cache_key` by
default. An explicit model `prompt_cache_key`, literal or interpolated, takes
precedence. The upstream `session-id` header uses the same value.

## Injected Notes, Reminders, and Todos

Context that used to be re-injected on every request is instead persisted once,
at the moment it becomes true, as a hidden typed message (`model/chat/notes.ts`):

- `mode`: announces a normal↔plan transition using the latest eligible mode
  note in history to avoid repeating the same instructions
- `workspace`: announces a workspace bind, re-bind, or unbind
- `command`: the zero-part chip for a queued/ran/failed slash command
- `reminder`: an interval reminder from the agent's own reminders or the user's
  reminder library
- `todo`: the stale-todo nudge

Notes are wrapped in `<system-reminder>` blocks, attributed to the session's
active agent **for the UI only**, hidden from search, and carry a typed `extra`
payload so the UI can render them as chips. Because the attribution is
cosmetic, provider history treats `hidden` messages specially: it never prefixes
them with a sender name, and never re-roles them as another agent's output —
a reminder keeps the role it was authored with.

Reminders are `reminders` rows scoped `own` (an agent's) or `library` (the
user's shared set, referenced by the agent's `libraryReminderIds`). Each has an
interval in successful provider steps and an optional `eager` flag that fires it on first
sight instead of waiting a full interval; `sessionState.reminderState` records
the `stepCount` at each reminder's last injection.

Todos live in a per-session `todos` row driven by two tools behind a single
`todo` agent toggle:

- `write_todo` replaces the list from a string array, preserving the status of
  tasks whose text is unchanged
- `edit_todo` sets the status of exact tasks using the compact
  `todo`/`doing`/`done` vocabulary, mapped to
  `pending`/`in_progress`/`completed`

When a session goes `TODO_NUDGE_INTERVAL_STEPS` (10) successful provider steps
without a todo write or edit while items are unresolved, a `todo` note is
injected with the formatted list. A docked todos widget renders the same list
for the user.

## Plan Mode

- Users can toggle plan mode from the composer, including in an empty
  chat, or via the `/plan` command. The model learns about the change
  through a hidden `mode` note.
- The `plans` table holds one plan per session with `draft`/`approved` status
  and a `dirty` flag marking manual user edits.
- With the agent's `plan` toggle enabled and an admin invoker, the main agent
  can call `write_plan` and `edit_plan` through `exec`. A successful save
  creates or revises a transcript review and ends the turn when the batch settles.
- The transcript review loads its content from `planPresentations`. An admin
  can approve the current revision, which records an approved snapshot, restores
  normal mode, and starts the implementation turn.
- Plan mode blocks dedicated file writes and edits. Workspace shell launches
  use a read-only sandbox and apply the shell approval policy for plan mode.
  External MCP tools follow their configured read-only policy.
- The client shows reviews in the transcript, renders carried-forward snapshots
  as plan links, and keeps an editable copy in the session plan section.

## Sub-Agents

An agent may delegate work to another agent it is allowed to spawn. The set is
resolved from the agent's `subAgents` policy (`allow`/`deny` plus ids) and
rendered into a roster string embedded in the `task` tool description; the tool
only exists when the roster is non-empty.

The model is fully **background**:

1. The model calls `task` with an agent name, a standalone prompt, and an
   optional short title.
2. The engine creates a hidden child session (`sessions.parent` records the
   parent session, stream, tool call id, and parent agent; the child's
   `userSessions` row is `hidden`). It resolves model and reasoning from the
   parent's settings and applicable overrides, then returns a start
   acknowledgement so the parent can continue.
3. The parent's tool part carries `subagentSessionId`, which the UI uses to
   render a live watch view — title, agent identity, stream status, and the
   child's last-request input tokens.
4. When the child's stream settles, its report is delivered to the parent
   session as its own user-role message carrying a `subagent-report` part
   (capped at 32KB; the full transcript stays in the child session), with a
   `complete`/`failed`/`stopped` status. An idle parent is woken to consume it.
5. A pending child tool approval appears in the parent chat and its inbox.
   The user can review it there or open the child. Direct questions to the user
   are reserved for the main chat.

Stopping the parent's current turn (`stopStream`) leaves its children running;
only tearing the session down — removal, disabling, or unlinking the agent —
cascades through `stopForSession`, which stops every child with its report
suppressed. A docked sub-agents widget lists running and settled children with
their token usage and lets the user open or stop them individually, and a
banner marks a session that is itself a sub-agent child.

## Prompt and History Construction

Prompt construction is operation-specific:

- `invoke`: normal agent prompts plus referenced library prompts, frozen through
  the session snapshot
- `compact`: compaction prompts append after the complete agent/history layout and produce a summary
  message
- `impersonate`: impersonation prompts append after the complete agent/history layout and produce a
  user-role message from the active user identity

Compaction and impersonation use plain, fully visible ordered lists in settings,
with dnd-kit drag handles and inline edit/copy/delete/enabled controls. Their
prompts preserve role and order and never become starter messages or header
previews. Empty agent lists inherit the user's list; empty user lists use built-in
defaults. An all-disabled nonempty list remains an override. User-scope queries
exclude agent-owned rows. Global prompts have been removed.

For these operations, agent prompts are evaluated first, then operation prompts,
in one interpreter pass. The agent's markers control its own layout only.
Operation prompts follow that entire layout, with optional command instructions
last; neither operation uses tools or writes the invoke snapshot.

Prompt items are evaluated through the sidecar interpreter so prompts can read
and mutate the session environment. If evaluation dirties the environment,
Convex patches the session environment after the provider step.

The interpreter supports inline `{{ expression }}` segments and fence-free
directives while leaving normal fenced code and inline backticks alone:

- `#eval` … `#end` for executable blocks
- `#if <expr>` / `#if` … `#then` for conditions in expression or block form
- `#elif`, `#else`, `#endif`

Directive lines leave no blank gap in the output. Dynamic code receives a fixed
bindings map from `packages/core/src/interpreter/env.ts`: `user`, `owner`,
`agent` (with `assistant`/`char`/`ai` aliases), `tools`, `isAdmin`,
`userCount`, `agentCount`, `workDir`, `agentDir`, `fileExists(path, { scope }?)`,
`readFile(path, { wrap, scope }?)`, and `getVar`/`setVar` backed by the session
environment store. File wrapping defaults to a `<file>` block, and the default
scope is `workspace`; use `{ wrap: false, scope: 'agent' }` to read raw personal
file contents. The former positional wrap and third options arguments are no
longer accepted: saved prompts using them must be updated manually.

Provider history is built from eligible done messages up to the stream context
boundary, joined through each turn's selected-version segments in order. For
`invoke` and `retry`, the processing turn is also included when it already has
parts so a multi-step stream can continue from its own tool calls. Before
conversion to model messages:

- attachments carry metadata with host-independent references and byte lengths.
  Eligible fresh attachments can embed contents for the current response.
  Later turns can retrieve contents through bounded `read_attachment` calls
- offloaded tool outputs are loaded back from storage
- snapshotted file-link parts are converted into file/directory/binary context
- sender names may be prefixed according to agent sharing settings, except on
  `hidden` messages, whose agent attribution is a UI convention
- other agents may be masked as user messages according to agent settings —
  again skipping `hidden` messages, so an injected reminder keeps its role
- a resolved user `$ <command>` is represented as a shell block carrying the
  command and its plain output, while raw tool parts on user messages are
  still stripped
- incomplete or orphaned tool calls/results are sanitized
- prompt messages are inserted around history markers
  (`message-history`, `system-boundary`)
- optional context trimming applies when the selected model has a context window

The editable default prompt reads workspace `AGENTS.md` through the sidecar
when an admin invoker, workspace, and exposed `read_file` tool authorize it.

## Tools

Tool selection is centralized in `packages/convex/src/model/tool/manifest.ts`,
and construction in `model/tool/build.ts`.

The [capability registry](packages/core/src/tool-capabilities.ts) defines the
built-ins and their settings groups.

| Section | Model tool names |
| --- | --- |
| General | `ask`, `sleep`, `read_attachment`, `copy_attachment`, `attach_file` |
| Memory | `search_memories`, `update_memory` |
| Collaboration | `task`, `yield` |
| Web | `web_fetch`, `web_search` |
| Workspace | `read_file`, `write_file`, `edit_file`, `shell`, `shell_output`, `kill_shell` |
| Planning | `write_plan`, `edit_plan`, `write_todo`, `edit_todo` |
| MCP and skills | `search_mcp_tools`, `call_mcp_tool`, `mcp_protocol`, `read_mcp_output`, `list_skills`, `read_skill` |

The All built-in tools checkbox controls every capability independently of
external MCP selections. Each group can be toggled individually.

The harness provides `list` for discovery, `info` for the live input schema and
description, and `exec` for JavaScript that calls enabled tools. `exec` supports
sequential or concurrent calls, structured output, per-call error handling, and
session-scoped JSON storage through `results.store` and `results.load`. Tool
calls made by the script retain their own approval, lifecycle, and transcript
state. See the [tool contracts](packages/core/src/types/tool-descriptions.ts).

Tool availability intersects explicit selections with role, workspace, subagent,
configured search, selected-server, valid skill metadata and retained-output
requirements. An undiscovered selected MCP catalog still permits discovery;
a known-empty catalog can expose protocol access without a call broker. Stored
MCP output remains retrievable without starting a process. Toolkit skills
can be read without granting normal filesystem access. All callable names and
capability keys are reserved before external names are considered.

The provider's native tool definitions remain frozen until cache reset. Live
capabilities can change independently and are discoverable through `list` and
`info`. Role, source, toolkit, target, and operation authorization apply at
execution time. Generated workspace, skill, and MCP notes record their tool
dependencies. After a reset, history filters incompatible or unstamped automatic
notes while preserving stored messages and past tool results.

Other automatic context audited during this change:

- Source-level project skill discovery still defaults on, but cannot expose tools
  or listings unless Skills is explicitly selected.
- The editable default system prompt loads AGENTS.md only through the existing
  admin/workspace/read_file authorization gate.
- User attachments, file references, selected prompts/reminders, past tool
  results, and explicit plan/read-only mode notices remain conversation content.
- Todo nudges follow the frozen Todo list selection. Tool guidance and recovery
  notices mention only exposed helpers.
- Compaction and impersonation retain their editable fallback prompts.
- File approval checks use the internal `/workspace/check-paths` sidecar endpoint.

Workspace tools use the built-in MCP bridge. `read_file` returns bounded text
with line or byte continuation, or provides an image preview. `write_file` and
`edit_file` return paths, edit or byte counts, and capped unified diffs. `shell`
returns model-facing text and retains terminal output for the UI.

`read_attachment` is independent of the workspace and sidecar. It accepts a
bearer reference, validates its token and filename, and reads UTF-8 by byte
offset or searches with RE2 patterns. Paging can continue via an operation ID.
Media reads are exposed for the current response and replay as metadata. When
attachment processing is enabled, `copy_attachment` writes an upload to a file
and `attach_file` snapshots a file as a downloadable result.

Tool failures are typed: adapters throw `ToolError`, which becomes an
`output-error` part on the message — there is no string-matching failure
heuristic. Malformed file edit/write calls go through schema repair
(`model/tool/repair.ts`): plain-string `edit_file` content is redirected to
`write_file`, and errors are made descriptive instead of crashing the step.
Failure durations and tool errors are accumulated into turn metadata.

Tool approval is enforced in Convex:

- Ordinary in-scope edits apply immediately and enter the turn checkpoint.
  Outside paths and restricted metadata can require path approval. The review
  can include a simulated diff before a file mutation runs.
- Shell launches use the sandbox when available and apply policy to the mode,
  working directory, and command. Path checks can flag restricted metadata,
  ignored paths, and external paths. Host execution and explicit sandbox retries
  have their own approval requirements. See [Shell Jobs](#shell-jobs).
- An approval can be remembered at `patterns` or `paths` scope, writing into
  `sessionState.toolApprovals` through `appendApprovals` (which drops additions
  past the cap rather than failing an approval the user already gave);
  agent-level `autoApprove` rules are merged in on top. Child approvals can be
  reviewed in the parent chat and relevant remembered grants apply to child work.
- Agent `autoApprove.paths` and session path grants share permissions: exact
  files and directory descendants may be edited without approval. Shell command
  approval remains independent. Relative entries follow the bound workspace;
  absolute entries stay fixed. `.` covers the workspace but not `.git`, which
  requires an explicit matching `.git` entry. Entries are literal (no glob,
  home, or variable expansion). Parent-relative entries such as `../project_2`
  grant access to sibling directories and follow workspace rebinds too.
- Path checks and file execution share sidecar canonicalization, including
  symlinks and new-file parents. Unresolvable targets never establish a grant.
  Dedicated file tools can access external paths with a matching grant, a
  one-time approval, or unrestricted mode. Browsing, mentions, and prompt
  helpers remain confined.
- External edits support absolute display paths, diff previews, and checkpoints.
  Undo is authorized for the recorded canonical target and rejects substituted
  symlinks. New path-list writes are capped at 500 entries and 128 KiB of UTF-8
  JSON; remembered approvals drop excess entries silently.
- Approvals carry an optional note. The picker's note editor shares one
  per-session composer draft: aborting ("Keep planning" / "Abort") preserves
  the note back into the composer, while a non-abort answer delivers it as an
  in-turn user message.
- Approvals are gated to admin users; scroll-follow resumes automatically
  after an approval.

Tool descriptions and edit-field descriptions are shared from
`packages/core/src/types/tool-descriptions.ts`; workspace tool input fields
are shared from `packages/core/src/types/workspace-tools.ts`. This avoids
drift between the model-facing tool definitions and the sidecar MCP server.

## Builtin Web Tools

`web_fetch` and `web_search` are model tools implemented as sidecar MCP tools.

`web_fetch` accepts a URL and optional length limit, uses the builtin
fetch/readability pipeline, returns clean markdown plus title/source metadata,
rejects empty readable-content extraction, and truncates long markdown to a
configured maximum.

`web_search` currently supports SearXNG instances; accepts category, language,
time range, safe search, page, and max-result options; tries configured
instances in order under a total time budget; and returns the first successful
result set or a combined failure message.

User settings store web search instances. The AI tool is only exposed when at
least one valid instance is configured.

## External MCP Tools

Users can configure external MCP servers in settings. A server is an
`mcpServers` row (client-generated `key` stable across renames, label, URL,
transport, enabled flag, order); its legacy tools and per-tool policies are
`mcpTools` rows, while complete revisions use `mcpCatalogs`/`mcpCatalogTools`; its
bearer API key is a `credentials` row. Public queries return an
`McpServerView`, which carries `hasApiKey` instead of the key itself. Saving
happens with the settings form through one `mcp.replaceAll` mutation; drafts
never hold the key. Oversized legacy settings are rejected explicitly; catalog
definitions use blob references and paginated summaries without schema slicing.

The transport is `auto` | `http` | `sse` | `ws` | `stdio`. **`auto` is the default**:
`mcpTransportCandidates` yields Streamable HTTP first (SSE is being deprecated;
WebSocket stays a deliberate user choice), the sidecar dials them in order, and
caches the winner per URL so later calls do not re-probe. Fallback happens only
on a connect failure — rejected credentials fail immediately without probing
the other transport, and an explicit transport surfaces its own error
unwrapped.

The client settings screen can discover tools by calling
`api.actions.mcp.discoverMcpTools`, which asks the sidecar to connect to the
external MCP server and list its tools. Input schemas are serialized as
strings because JSON Schema commonly contains `$`-prefixed keys that Convex
validators reject as object field names. Each tool can carry a user-authored
`descriptionOverride`, which `mcpToolDescription` prefers over the server's own
description.

Agents can select direct MCP tools or discover and call available targets
through the broker. `mcp_protocol` lists and retrieves prompt templates and
resources and reads server initialization details. Catalog refresh follows
continuation pages and preserves the prior usable revision if refresh fails.

External calls flow:

```text
AI SDK tool call
  -> Convex tool wrapper
    -> durable Convex operation + transcript checkpoint
      -> sidecar /mcp-ext/operations/start (idempotent)
        -> persistent MCP client transport
          -> external MCP server
      -> status/result polling, durable result storage, acknowledgement
```

Results retain text, supported media, content blocks, structured data, and
metadata. Large results provide a bounded preview and a reference for
`read_mcp_output`. Calls expose progress, cancellation, and distinct startup,
inactivity, and absolute deadlines. Each invocation rechecks live server and
tool selection and applies the configured plan/read-only policy.

## Workspace and Sidecar

The sidecar owns local machine interactions that Convex cannot or should not
do directly:

- builtin MCP server at `/mcp`
- external MCP discovery/calls at `/mcp-ext/list` and `/mcp-ext/call`
- PTY shell job routes under `/shell` (SSE streaming plus control endpoints)
- prompt and message interpolation at `/eval/prompts` and `/eval/message`,
  including the workspace-backed `readFile`/`fileExists` helpers
- agent import/export image routes under `/io/agent/*`
- image thumbnail/PNG processing under `/io/image/*`
- workspace directory and file listing, linked file reads, and diff previews
  under `/workspace/*`
- turn capture, finalization, restore/reapply, and cleanup under `/checkpoints/*`

Workspace context is derived from Convex session folders and personal agent
homes. Convex actions authorize the user and session, then send the current
filesystem context to the sidecar.

The first folder source is the relative project base. Tools can address it
with `workspace://`, an assigned personal home with `agent://`, or managed
chat storage with `session://`. Shell commands can use the chat directory as
their default when there is no project. Dedicated file writes participate in
turn checkpoints. The changes summary shows net diffs and offers conflict-checked
Revert and Reapply, including for files written by tracked background work.

The sidecar workspace layer handles directory picking/listing, file index
generation (preferring `git ls-files` with a glob fallback), file and
directory mention resolution, safe line-windowed file reads, write/edit
operations with no-op rejection, BOM/line-ending preservation, capped unified
diffs, simulated diffs for approval previews, path sensitivity checks, and
workspace instructions discovery. The turn checkpoint manager coordinates
writes and transactional restores against overlapping workspace roots, and
captures before/after snapshots with bounded concurrency across disjoint roots.

Convex never reads arbitrary local files directly. It calls the sidecar only
after auth and role checks, using the dedicated internal Bearer credential.
The sidecar rejects unauthenticated operational requests. The sidecar does not hot-reload; changes to it
require a restart.

## Shell Jobs

Supported commands run in an offline filesystem sandbox by default, with
writes restricted to authorized roots and temporary storage. The backends are
Bubblewrap on Linux, Seatbelt on macOS, and MXC or a qualified Docker fallback
on Windows. An eligible failed command can request a host retry. The review
can allow one attempt or remember a session grant by safe command prefix or
exact command and shell. See the [sandbox guide](docs/sandbox.md).

Shell execution has four consumers over one PTY-backed job registry
(`packages/sidecar/src/shell`):

- the `shell` model tool, which starts sidecar jobs and yields preliminary
  terminal tails plus final model-friendly text
- user `$ <command>` messages, driven by the self-rescheduling runner action
  described above, which resumes a still-running job across windows
- the terminal UI, which streams job output and manages stdin, resize,
  detach, and kill/list controls
- the background-job watcher, which follows a job whose tool call already
  settled and wakes its agent when it exits

A job can outlive its tool call when `shell` starts with `wait: 0`, a
user detaches a foreground job, or a `shell` or `shell_output` wait reaches
its deadline. The tool part settles with status `background`, which prompts
`trackJob` (`model/tool/shellTools.ts`) to register the job. The registration
is released when the agent reads the job's final status or uses `kill_shell`.

A registration is a `shellJobs` row, watched by a self-rescheduling internal
action (`model/shell/jobActions.ts`) built on the same windowing as the
user-shell runner: `_beginWindow` refreshes a heartbeat and returns the
scrollback, `_carry` hands a still-running job to a fresh window, and `_report`
settles it. Unlike the user-shell runner it writes nothing per tick, because
the original tool call's terminal already tails the live job. A cron restarts
watchers whose heartbeat went stale, so a crashed action does not strand a job.

`killSessionJobs` decides what a stop sweeps: a finalized turn kills only the
foreground jobs it owns, while `stopForSession` (removal, disable, agent
unlink) releases the watches first and then kills with `includeBackground`,
because a torn down session has nothing left to hand the output to.

The result is delivered exactly like a sub-agent report (`model/shell/jobs.ts`
mirrors `deliverChildReport`): a `shell-report` part on its own user-role
message attributed to the agent that started the job, which wakes an idle
session through `reserveInvokeTurn` and is otherwise picked up by the running
turn's follow-up gate. Tearing a session down releases its watches; stopping a
turn does not, matching the sub-agent rule.

Job output is pushed over **server-sent events** rather than polled; the SSE
connection between Convex and the sidecar is recycled periodically to stay
under Convex's response size limits. The registry is session-scoped: it limits
running jobs per session, keeps a bounded output ring buffer addressed by
absolute offsets, supports stdin/resize/kill/list, foreground-only cleanup,
and optional include-background cleanup.

Whether a job is waiting for input is **probed, not guessed**: on Linux the
sidecar walks the job's process tree through `/proc` and reports `waiting` when
any descendant is blocked in `read(2)` on a pty (combined with an alt-screen
signal). Elsewhere, or when `/proc` is unreadable, it reports false. That flag
is what drives terminal auto-expansion in the UI.

Foreground commands have a shorter default timeout. Background commands can
run longer and are later queried by `shell_output`; a foreground command can
also be detached into the background after it has started. Finished jobs are
retained briefly and swept, with a short post-exit grace period so final
output is flushed before status changes.

The React UI tails jobs through the SSE feed, caches tails to avoid layout
churn, lets admins kill or detach live jobs from a shell block, and shows a
docked widget listing running session terminals with per-job and stop-all
controls. Transcript rendering groups consecutive shell calls into a single
visual run, hides empty terminal surfaces, and only auto-expands terminals that
are actually waiting.

## Attachments, Generated Files, and Large Output

User uploads are stored in Convex storage. `attachmentFiles` owns the blob,
preview metadata, authoritative byte length, and unguessable sharing token;
`attachments` rows are session/message references to that durable identity.
The canonical `/attachments/<token>/<filename>` URL serves bounded files or
redirects larger ones to the current storage URL. Copying an attachment instead
produces a clickable `[📎 filename](attachment:<token>/<filename>)` Markdown
reference without a deployment hostname. Sending such a reference creates a
new session-local reference to the same file, and clicking it resolves the
current deployment's download endpoint. The blob and preview survive until the
final reference is removed; abandoned staged uploads retain the existing
24-hour cleanup policy. File size and preview MIME type come from Convex storage
metadata rather than client claims.

Attachments enter provider history with metadata. The composer can embed
eligible text, images, audio, and video for one logical response, subject to
size, format, and provider limits. Later responses retain the metadata and can
load content again through `read_attachment` or by reattaching the reference.
Image previews carry their own MIME type.

Text entries in the file strip open a line-numbered, monospace viewer for both
composer drafts and stored message attachments. The browser streams at most the
first 1 MiB, preserves UTF-8 character boundaries, and marks a bounded preview
so very large attachments do not overwhelm the page. Known media types keep
using the existing thumbnail and lightbox path.

AI-generated file parts are offloaded during streaming: data URLs are parsed,
bytes are stored in Convex storage, an attachment row is created with
`streamId` and `messageId`, and the message part is replaced with an
`attachment:<id>` reference.

Large tool outputs are also offloaded during streaming: over-threshold outputs
are stored as JSON in Convex storage, tracked by an `offloadedOutputs` row,
and the message part keeps a compact preview plus `outputRef`.

When building provider history, offloaded outputs are loaded back from
storage. When streams complete, fail, stop, retry, or are removed, cleanup
checks all content rows of the affected turn — across versions and segments —
so blobs referenced by older or unselected versions are preserved while truly
unused blobs are deleted. A cron-level pruning path also handles stale
orphaned output rows.

## Import and Export

Session archives export a version, exported timestamp, session title,
sanitized messages (including message type, hidden flag, and `extra`), sender
snapshots, and referenced avatars. Attachments are intentionally converted to
text placeholders during session archive export/import, while avatars can be
carried through storage ids.

Archive sender snapshots are `{ name, avatarKey?, appearanceKey? }`, where
`appearanceKey` indexes a top-level `appearances` record so a look shared by
many messages is written once. On import, looks are re-interned: two archived
keys holding the same look collapse onto one `appearances` row, and a message
referencing a missing key imports without one. This format is not backwards
compatible with exports made before 2026-08-03.

Agent import/export is split between Convex model logic and sidecar image I/O:
the sidecar handles PNG metadata and image conversion, while Convex validates
and creates agent/avatar/settings data — including copying the agent's prompt
and reminder rows, which are no longer part of the agent document.

## Search

There are two distinct search systems:

- Session-list search over `userSessions.search_title`
- In-session message search over `messageContents.search_contents`

Message search indexes per-segment `searchText` generated from text parts and
bounded tool inputs; reasoning and tool outputs are excluded so search stays
focused on authored content and meaningful commands, and messages flagged
`hidden` (injected notes, command chips) are excluded entirely. Because the
index covers every version's segments, hits are post-filtered to each message's
selected version (with over-fetch when a page starves). Selecting a different
version rewrites the turn's denormalizations.

The history search dialog uses debounced paginated Convex queries. Selecting a
result anchors the bounded message window around the hit's message **and
segment** and highlights it in the virtualized list.

## Local UI State and Presentation

The project distinguishes persistent server settings from local UI
preferences. Server settings include profile, model providers, prompts,
reminders, MCP servers, web search instances, fonts, theme, custom CSS, and
agent behavior — with the agent-overridable subset resolved through
`overridableFields`. Local state covers sidebar layout, drafts, scroll
positions, the agent-editor selection, and the `?view=` path described above.

Names and looks are snapshotted onto messages so historical messages keep their
original appearance even if the user or agent changes later. The snapshot is
three fields — `senderName`, `senderAvatarId`, `appearanceId` — where the look
(custom CSS plus resolved theme snapshot) is **interned**: `model/appearances.ts`
hashes a stabilized serialization (key order does not matter) and reuses the
existing row, so a thousand messages sharing a look cost one document. An empty
look interns nothing. `senderName` is resolved through `toDisplayName()` at
write time, since `displayName` is free text where blank is not the same as
unset.

On the client, `AppearanceProvider` resolves every look on screen through one
batched `appearances.getMap` query, and `useScopedAppearance` mounts each
distinct look once as a ref-counted `<style>` element: the theme's palette
variables are declared on a generated scope class, the custom CSS is wrapped in
`@scope (.<class>)`, and a themed scope additionally wears
`theme-scope light|dark`. Theme previews are scoped the same way — derived
`--base-*` variables are redeclared per `.theme-scope`, and portalled surfaces
opt in through `ThemeScope` — so previewing a theme in a dialog never repaints
the app.

A row's look is **layered and side-symmetrical** (`useMessageLook`). Every row
carries the user's custom CSS as the base block and the agent's over it, joined
into one `@scope` rule so the agent's rules win the ties — an agent styling
`.user` restyles the other side of the conversation, while the user's `.ai`
rules still reach agent messages. The palette, in contrast, is never shared:
a human-sent row pins the sender's snapshot theme (falling back to the viewer's,
then to the default source color), so a themed agent recolors the app without
recoloring anyone else's messages, and only agent-sent rows are left to inherit
the agent-tinted document. Which side a row is on comes from `sender.type`
rather than the role, since an injected note is a `system` message wearing the
agent's look. The agent half of a human row comes from the session's live active
agent, since no agent look is snapshotted there. Message role classes are
`.user`, `.ai`, and `.sys`.

Focus and viewport handling are centralized:

- `focus-return` registers the composer as the fallback focus target; modal
  layers hand focus back when they close, and so does the window when it
  regains focus. Coarse-pointer devices are excluded so a tab switch cannot
  pop the on-screen keyboard, and covered (inert / `aria-hidden`) targets are
  skipped.
- `keyboard-inset` gives `ChatLayout` a bottom inset so the dock clears the
  virtual keyboard without relying on `interactive-widget` or the
  VirtualKeyboard API.
- Container focus rings target their own direct trigger, so a focused terminal
  or nested block does not light up its ancestors.
- URL state is read through single-parameter subscriptions
  (`useLocationProperty`) rather than a whole-search hook, so a widely-read
  hook cannot re-render the app on every navigation.

The frontend uses workers for Shiki highlighting, theme work, and dynamic prompt previews, and a shared
KaTeX cache for math, so expensive rendering support does not block chat
interactions. The same Shiki/Tiptap editing primitives serve visible message
code, prompt directives, user scripts, and custom CSS settings.

## Testing Shape

The Bun suites live under `tests/features/<feature>` with a small shared smoke
suite. Browser specs are opt-in and organized by feature. The
[test guide](tests/README.md#ownership) maps suites to commands and describes
the fixture, browser, and performance coverage. Representative areas include:

- stream lifecycle: claim freshness, over-cap segment splitting, rollover,
  retry, resume, debounce, slow mode, and reasoning durations
- sub-agent lifecycle and spawnable-agent configuration
- prompt snapshots, tool manifests, and Anthropic prompt caching
- provider history: selected-version joins, multi-segment concatenation, and
  tool pairs across segment boundaries
- segment-granular window math and server-side segment joins
  (`message-window-budget`, `message-window-join`)
- part addressing, range deletion, and segment-scoped message evaluation
- message rows (key stability under segment prepends), retained
  message-merge, message geometry, and message-store behavior
- tool approval, approval streaming, approval notes, unresolved approvals,
  auto-approve rules, tool output and generated-attachment offloading, tool
  errors, and tool-call repair
- plan mode, mode notes, reminder due/injection, todo writes and nudges, and
  the command queue
- shell job behavior at both the sidecar route and model-adapter level
- prompt merging, markers, preview, and workspace instruction handling
- interpreter parsing: eval blocks, conditional blocks, and helper evaluation
- markdown: serialization round-trip stability, indentation, literal and
  sanitized HTML, HTML scanning and preview, list rendering
- client editor behavior: drafts, draft restore, form drafts, line breaks,
  block openers, reveal-insert, fullscreen views, view paths, reparenting
- file mentions, workspace files, agent import/export data, avatar thumbnails
- auth setup, site URL behavior, and allowed-origin rules (`auth/origins`)
- sidecar MCP edit, preview diffs, eval file helper, web fetch, SearXNG search
- query projections: the exact key set `sessions.list`, `userSessions.list`,
  and `agents.list` return, asserted so a leak is a test failure
- credential isolation: keys land in `credentials` and never in a listing;
  removing a server or provider takes its tools and credential with it
- write caps: part splitting, snapshot re-clamping, environment caps, silent
  approval-list truncation, and multi-segment inserts
- typed fields: every `extra` payload its writer produces, resolved usage
  counts, and the settings patch/clear argument validators
- prompt rows: row merging matches the old inline arrays, agent-over-owner
  fallback, stale agent references, `replaceScope` diffing, and scope caps
- appearance interning (hash stability, sharing, empty looks), scoped
  appearance class generation, and archive appearance round-tripping
- user shell: prefix parsing, model-facing blocks, the runner's window /
  heartbeat / reap lifecycle, and composer shell highlighting
- MCP transport candidates and negotiation, including auth-failure short-circuit
- tool composition, live tool selection, linked toolkits, and skill catalogs
- plans and transcript review, child approvals, and turn checkpoint restoration
- memory tools, recall and indexing, scheduled recurrence and run outcomes,
  and notification delivery and actions
- agent form value contracts (never `undefined`, `unset` completeness, the two
  save halves) and cmdk keyword-based command filtering

The suite mirrors the architecture: pure helpers are tested directly, Convex
model behavior is tested through backend-oriented tests, and sidecar behavior
is tested at the MCP/shell boundary.

## Architectural Boundaries

Current boundaries are clear:

- React is the presentation and interaction layer.
- Client hooks translate Convex state into UI stores and commands.
- Convex public functions authorize and delegate.
- Convex model modules contain application behavior.
- Convex actions perform Node-only and provider/sidecar work.
- `packages/core` holds shared contracts and runtime-neutral logic.
- The sidecar owns local filesystem, shell, MCP transport, image, and
  workspace operations.
- Provider actions resolve model and connection settings for agent streams,
  title generation, and text rewording. Connection actions also support account
  sign-in and model discovery.

This separation lets the project support local coding workflows while keeping
the realtime conversation state durable and queryable in Convex.

## Current Direction

The recent work shows the project moving in these directions:

- **Uniform content storage**: splitting, retrying, and editing are all
  operations on `(version, segment)` rows of one turn doc; the
  continuation-doc era is gone entirely.
- **Byte-bounded everything**: streaming writes, query pages, and the client
  window are all capped by byte budgets, keeping hot-path document sizes and
  realtime payloads small regardless of how large a single turn grows.
- **Stable request prefixes**: freezing evaluated prompts and the tool wire
  shape per session, then adding explicit cache breakpoints, treats the
  provider prompt cache as a first-class resource rather than a side effect.
- **State as transcript**: modes, workspace binds, reminders, todos, commands,
  and sub-agent reports are all persisted as typed messages at the moment they
  happen, instead of being recomputed into every request.
- **Background delegation**: sub-agents run as hidden child sessions that
  never block the parent turn and report back as content.
- **Scroll stability as a hard requirement**: window-scroll virtualization,
  grow-only row heights, intra-segment row keys, append-only live windows,
  grow-only retained-segment merges, slide convergence, version holds, and
  persisted scroll positions all serve the same goal — no viewport jumps.
- **Nothing lost on the client**: every editor, form, and scroll position
  drafts locally and restores behind an explicit confirmation.
- **Literalness with a safe renderer**: stored text is verbatim; escaping,
  sanitizing, and previewing are the renderer's responsibility.
- **Push and probe over poll and guess**: terminal output arrives over SSE, and
  interactivity is determined by inspecting the process tree rather than by
  matching output patterns.
- **A document per thing, not a document per user**: unbounded and hot fields
  keep moving out of the documents clients subscribe to and into indexed tables
  — prompts, reminders, toolkits, credentials, session hot state, and
  interned appearances. Documents that stay are small and change rarely.
- **Nothing unbounded, nothing untyped**: every writable field has a cap with a
  uniform error message, and the remaining `v.any()` escape hatches have been
  replaced with real validators.
- **Least data over the wire**: widely-subscribed queries return projections
  rather than documents, and secrets have no read path at all.
- **Deployable, not just runnable**: configurable ports and bind addresses,
  origin-aware auth and CORS, a documented HTTPS reverse-proxy setup, and a
  signup switch move the project from "runs on localhost" toward "can be
  exposed on purpose".

The codebase is no longer mainly a chat renderer around Convex messages. It is
a multi-service self-hosted AI workspace whose core complexity is coordinating
durable realtime streams, versioned segmented turns, configurable agents,
delegated background work, local tools, shared sessions, and a responsive
large-message UI.
