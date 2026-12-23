# Testing

Run the smallest set that exercises the behavior you changed:

```sh
bun test                           # Critical smoke checks
bun run tests toolkits         # Feature coverage, including its smoke cases
bun run tests runtime -t 'claim'    # Filter a feature by test name
bun run test:all                   # All Bun tests, including smoke
bun run test:browser skills        # Only this feature's browser tests
bun run test:browser               # All Chromium and WebKit tests
bun run tests --help               # List available suites
```

`scripts/test.ts` is a thin dispatcher to native Bun and Playwright commands.
It discovers feature directories automatically; adding a suite needs no package
script. `bun run tests smoke`, `bun run tests all`, and `bun run tests browser`
also work. Full Bun runs use a fresh process per feature and stop on failure.
Native flags pass through to each selected suite, including during `all` runs.
Use separate output paths for per-suite reports to avoid overwriting them.
When filtering `all` or `ui` by name, add `--pass-with-no-tests` to allow suites
or files without matches.

For one file, explicitly enable feature discovery:

```sh
bun test --path-ignore-patterns '**/browser/**' ./tests/features/toolkits/configuration.test.ts
```

Bun combines positional file filters with **OR**, so appending a filename to a
feature command does not narrow it. Use the direct-file command above, or pass
`-t` to filter test names.

## Ownership

Tests belong to their primary feature, across client, backend, and sidecar code.
An import of another feature does not require its entire suite. Shared fixtures
live in `helpers/`, `setup/`, and `fixtures/`; browser fixtures stay in `browser/`.

| Suite           | Behavior                                                                 | Browser command              |
| --------------- | ------------------------------------------------------------------------ | ---------------------------- |
| `memories`      | Memory tools, recall, semantic search and embedding model lifecycle     | `test:browser memories`       |
| `runtime`       | Streams, retries, history, tools, approvals, subagents, commands         | `test:browser runtime`       |
| `toolkits`      | Manifest discovery, activation, credentials, linked context              | `test:browser toolkits`      |
| `mcp`           | Protocol, transports, catalogs, brokers, durable operations              | `test:browser mcp`           |
| `skills`        | Skill libraries, imports, verification, agent homes, file transitions    | `test:browser skills`        |
| `shell`         | Command policy, terminal output, jobs, watchers, streaming               | —                            |
| `providers`     | Connections, model discovery, SDK request adaptation, cache usage        | `test:browser providers`     |
| `sessions`      | Agents, folders, search, message projections, navigation                 | `test:browser sessions`      |
| `editor`        | Markdown, completion, source editing, interpreter, evaluation workers    | `test:browser editor`        |
| `task-scheduler` | Calendar recurrence, missed runs, session launch and run outcomes | — |
| `notifications` | Delivery, queues, approvals, service worker                              | `test:browser notifications` |
| `auth`          | Authentication, account security, origins, rate limits                   | `test:browser auth`          |
| `desktop`       | Desktop connection policy and update consent, cancellation and ordering  | —                            |
| `updates`       | Installation, upgrades, rollback, migration deployment, runtime bundling | —                            |
| `ui`            | Shared primitives, scrolling, appearance, reusable forms                 | `test:browser ui`            |
| `core`          | Shared path authorization, attachments, bounded reads, errors            | —                            |

Use `bun run tests <suite>` for every suite in the table. Each command selects only
its `features/<suite>/` directory and its existing `smoke/<suite>.test.ts`, if any.
Smoke cases have one owner and run once in `test:all`.

## Adding and maintaining tests

Follow the risk-based policy in [AGENTS.md](../AGENTS.md). Reuse or extend existing
cases before adding new ones. Keep distinct authorization, data integrity,
concurrency, lifecycle, and regression checks. Avoid tests that only freeze CSS,
copy, constants, or a library's behavior.

Default discovery excludes `features/` and `browser/`. Put new comprehensive
tests in their feature directory; new features do not automatically expand smoke.
The full command runs features in fresh Bun processes to avoid dependencies on
cross-feature module state. The UI suite runs each file in a fresh process to
isolate its module mocks without Bun 1.3's unstable `--isolate` realm swaps. All
suites preserve the evaluator preload without reloading its WASM dependencies
between isolated files. Keep DOM setup scoped to files that need it; evaluator
initialization remains unchanged.

Prefer readiness signals to fixed sleeps. Real process, HTTP, timer, and browser
checks remain useful when they exercise additional behavior. Keep them in the
appropriate opt-in suite, using local fixtures instead of deployment credentials.
The five existing REA conformance cases require `CORVORI_REA_ROOT` pointing to
a local toolkit; otherwise they remain explicitly skipped.

## Local memory models

Run `bun --no-env-file scripts/memory/run.ts` with the launcher's Node 24
runtime and both model bundles in `CHAT_DATA_DIR/models` (defaults to
`.data/models`). Pass `--download` to explicitly fetch missing bundles,
about 755 MB in total. The benchmark checks file integrity and CPU inference
before comparing each pinned profile against labeled multilingual examples.
Pass `--details` to print missed and unwanted automatic recalls, including
the query, expected and delivered note IDs, and top similarity scores.
The benchmark uses fixture notes and never reads the app's memory bank.
Each model gets 888 scored cases, including 224 multilingual checks and
664 automatic recall turns. The long-note check and timings are separate.

### Multilingual checks

The sidecar normalizes vectors and removes directions shared by translations
of a generic question and by first-person phrasing. Both profiles use the
same reference texts. The original 160 development cases cover residence,
allergies, pets, music and birthdays. They reproduce the pinned threshold
from the midpoint between the weakest correct hit and strongest unrelated
hit. They select the score spread that maximizes hits in the top three,
breaking ties by precision. The benchmark fails if these results drift,
a required answer is missed or an unrelated query returns a match.

The separate book and bicycle cases test same-language retrieval and both
directions of translation with English. Each bank has four records including
a close distractor. On a local Apple Silicon run with Node 24 and two CPU
threads, both models found the target in all 32 cases and returned no hits
for all 32 unrelated questions. Mean precision is the average fraction of
returned results (up to three) that answer a relevant query.

| Language | Relevant queries | Harrier precision | Granite 311M precision |
| --- | ---: | ---: | ---: |
| English | 2 | 100% | 75% |
| Spanish | 6 | 100% | 100% |
| Simplified Chinese | 6 | 100% | 80.6% |
| Hindi | 6 | 100% | 100% |
| Modern Standard Arabic | 6 | 91.7% | 75% |
| Japanese | 6 | 100% | 91.7% |

### Automatic recall

The original [development](../scripts/memory/development.ts) and
[evaluation](../scripts/memory/evaluation.ts) each have 36 distinct notes,
136 distinct user messages and 192 scored turns. The two sets share no
notes or messages. Each includes ten five-turn conversations. A broad
question runs against a single bundled profile, the mixed bank and a bank
with no direct facts about the user. Forty specific questions run with
and without the answer. Other cases include indirect requests, references
to the wrong person, topic changes and quotes that resemble personal
questions.

The baseline embeds each user message as written. It ranks the bank by
cosine similarity, keeps ten candidates, applies the app's semantic filters,
takes five, removes notes already seen in the chat and applies the live
three-note and 2,000-character limits. It assumes the full chat fits in
context. It does not simulate database latency, timeouts or the agent's reply.

- A hit means at least one acceptable note reached the turn. Any direct
  personal note counts for a broad question in a mixed bank.
- A noisy answer is an answerable turn with any irrelevant note, even
  alongside a correct result. A false recall is a turn with no relevant
  notes that still received one. A noisy chat has either kind of error.
- Each evaluation set has separate per-model regression limits for hits, noisy
  answers, false recalls, total unwanted notes and noisy chats. These are
  baselines on deliberately difficult cases. They do not predict how often
  a live user will see errors.

The offline search varies the minimum score and the allowed gap from the
best result using development cases only. It preserves the multilingual
development checks and rejects increases in any measured noise count.
It checks the original and context sets independently before ranking eligible
settings by combined hits, then by the fewest unwanted notes.
A separate comparison lowers the threshold just enough to pass every
single-note overview in development. Both comparisons report evaluation
results without changing any app settings.

The pinned profiles produced the following results on the original 192 evaluation
turns. The last column uses only the 46 turns in the ten conversations
where no new note was needed.

| Model | Hits | Noisy answers | False recalls | Noisy chats | False recalls in chats |
| --- | ---: | ---: | ---: | ---: | ---: |
| Harrier q4 | 47/68 | 3/68 | 44/124 | 2/10 | 2/46 |
| Granite 311M q8 | 43/68 | 11/68 | 34/124 | 1/10 | 1/46 |

Both profiles missed all eight broad questions with a single bundled
profile. The lower threshold raised hits on those eight to six for Harrier
and seven for Granite, but also raised false recalls in the conversations
to 36/46 and 44/46 respectively. Neither model found a better global cutoff
and spread on the tested grid under the development constraints.

### How context affects recall

The [context development](../scripts/memory/contextDevelopment.ts) and
[context evaluation](../scripts/memory/contextEvaluation.ts) sets each add
140 turns, covering 12 facts, 8 distractor notes and four five-turn chats.
Each full split now has 56 notes, 252 distinct messages and 332 turns.
Development and evaluation share no notes or prompts.

The same question appears alone, after a request to recall an earlier
conversation, and after an instruction to work on the wording. Other
turns ask about someone else, withdraw the question, add instructions
after it, or remove the relevant fact from the bank. For a broad request
with a concrete example, the target is the specific fact requested.
These cases deliberately concentrate on confusing prompts. The false
recall rate here does not estimate the rate in ordinary use.

The [offline comparison](../scripts/memory/questionRetry.ts) tries at most
one extra search when the full message returns no semantic matches. It
finds the last question in a multi-sentence message. The stricter variant
requires the question to be the final sentence and both searches to rank
the same note first. It returns only that note if the question clears the
usual threshold. Each variant replays the conversation with its own set
of previously recalled notes. Neither variant runs in the app.

Results on the 140 new evaluation turns follow. Extra searches count
logical retries even when the benchmark reuses a cached embedding.

| Model | Strategy | Hits | False recalls | Noisy answers | Extra searches |
| --- | --- | ---: | ---: | ---: | ---: |
| Harrier | Whole message | 50/50 | 59/90 | 0 | 0 |
| Harrier | Retry last question | 50/50 | 61/90 | 0 | 17 |
| Harrier | Require final question and agreement | 50/50 | 61/90 | 0 | 8 |
| Granite | Whole message | 47/50 | 55/90 | 5 | 0 |
| Granite | Retry last question | 50/50 | 64/90 | 5 | 23 |
| Granite | Require final question and agreement | 50/50 | 60/90 | 5 | 13 |

Both variants recovered the favorite-food example in development.
Neither improved the original evaluation results. Both increased false
recalls in the new evaluation cases. For example, with the instrument
note missing, Harrier returned a performance venue when asked which
instrument the user plays.

A separate sensitivity check lowered each model's cutoff to the pizza
note's score on the full development prompt, rounded down to four decimal
places. The spread stayed fixed. Across all 332 evaluation turns, the
extra hits came with substantially more unwanted recalls.

| Model | Cutoff | Hits | False recalls | False recalls in chats |
| --- | ---: | ---: | ---: | ---: |
| Harrier | 0.3511 | 97/118 | 103/214 | 6/64 |
| Harrier | 0.3255 | 99/118 | 122/214 | 15/64 |
| Granite | 0.5324 | 90/118 | 89/214 | 4/64 |
| Granite | 0.3977 | 98/118 | 181/214 | 47/64 |

### Runtime sample

| CPU sample | Cold query | Warm query | Query during switch | Rebuilding this model |
| --- | ---: | ---: | ---: | ---: |
| Harrier q4 | 2,008 ms | 191 ms | 189 ms | 8.1 records/s |
| Granite 311M q8 | 1,158 ms | 6 ms | 23 ms | 39.9 records/s |

Cold queries include loading the encoder after bundle verification. Rebuild
rates use 12 short notes with a concurrent query on the other model and
exclude database and network overhead. The benchmark process peaked at
about 1.8 GB of resident memory. Session disposal can leave memory allocated
in the runtime. These are small synthetic samples and single-run timings.

Both profiles retrieved the 3,975-character test note. Automatic recall
uses the first 2,000 characters, so it omitted the fact at the end and
left no space for a second note. The benchmark reports this separately.

## Sidebar performance

See [Performance Analysis](PERFORMANCE_ANALYSIS.md) for benchmark results and
the optimizations they informed.

Install Chromium once with `bun x playwright install chromium`, then run
`bun run test:perf sidebar`. The suite uses the repository's pinned Convex
backend, a disposable database, synthetic accounts, and the built client.
It deploys a fixture to the temporary backend to control stream timing without
contacting a model provider. The function-log checks count uncached query
executions and database reads.

The JSON report is written to `test-results/perf/sidebar.json`, including
completed scenarios if a later scenario fails. Compare the original global
query with the scoped query under each private-session load. Chromium reports
the delay to the sidebar indicator separately. Timing is report-only. Incorrect
streaming status, timeouts, or excessive query work fail the run.

## Workspace checkpoint performance

Run `bun run test:perf checkpoints` to exercise the sidecar's checkpoint
manager with temporary workspaces and real snapshots, file edits, and
checkpoint records. It compares one and four scan slots for batches of 1, 4,
and 8 independent turns with 100 files per workspace.

The report at `test-results/perf/checkpoints.json` includes scan-slot wait,
scan duration, p50 and p95 for begin, finish, and batch completion, and turn
throughput. Timing is report-only. The suite fails if independent captures
cannot overlap, conflicting captures are admitted, the scan cap is breached,
or a checkpoint records the wrong changes.

## Shared-session send performance

Run `bun run test:perf shared-sends` against a disposable local Convex
deployment. Synthetic users send silent text through the authenticated chat
mutation. The suite varies member count, ordinary inbox depth, and protected
request depth. It runs four concurrent sends in one chat and across four
chats with distinct or overlapping recipients. The separate-chat cases run
at capacity and with 16 ordinary unread items per inbox. Shallow inboxes
return to the seeded depth between rounds. Authenticated inbox subscriptions
start before each workload. Setup and inbox verification run outside the
measured latency.

For the activity comparison, the suite runs four concurrent sends in a
four-member chat and a 16-member chat with full inboxes. It repeats both in
a second disposable deployment whose function copy skips the per-member
`lastMessageAt` patch. The fixture checks the member and session activity
fields in both variants. Notification delivery and the rest of the send
transaction use the same code in both runs.

The report at `test-results/perf/shared-sends.json` includes p50 and p95
acknowledgement and recipient delivery latency with sample counts, send
throughput, database documents and bytes per committed send, and transaction
retries by the conflict table Convex reports. The first warm-up batch reports
work separately to capture lazy count initialization. Timing is report-only.
The suite checks sender exclusion, activity updates, exact retention, bounded
steady-state reads, and sends that race a read or discard mutation.

Run `bun run test:perf shared-sends --notification-batches` to compare
synchronous delivery with a scheduled mutation in a second disposable
deployment. The comparison runs four independent chats with distinct or
overlapping recipients at 16 and 100 ordinary unread items. Each variant
uses two warm-up batches and twelve measured batches per case. The prototype
queues a durable batch with the message and consumes it atomically with
delivery. It rechecks the original recipient memberships and uses the same
inbox retention as the synchronous path. An out-of-band probe checks
rollback, concurrent replay, and a recipient who leaves and rejoins.

The comparison writes `test-results/perf/shared-sends-notification-batches.json`.
It adds recipient latency after sender acknowledgement, throughput until
both send and delivery settle, worker retries by conflict table, and
database work in send and delivery attempts. Subscription work is reported
separately for the unread-list subscription. Seeding, warm-ups, and fixture
resets are excluded. Recipients are observed at subscription delivery,
before toast or desktop rendering. The prototype has no automatic recovery
for permanently failed jobs.

Run `bun run test:perf shared-sends --recipient-batches` with Chromium installed
to compare synchronous delivery, a scheduled batch per message, and a bounded
worker per recipient. The suite runs twice in reverse variant order on disposable
deployments. It measures single sends, four-chat bursts, and 30-second workloads
at 4, 8, and 16 sends per second. Expect a local run to take at least 18 minutes.
It records actual dispatch and acknowledgement rates, unread subscription
delivery, time to drain, worker batch sizes, queue age and depth from completion
logs, retries by table, and database work for mutations, the unread list, and
the notification summary. Queue peaks describe observed completion order.

The suite writes `test-results/perf/shared-sends-recipient-batches.json`.
The report includes the latency and cost gates and results from the scheduler
recovery, pending inbox actions, and Chromium navigation probes. Missing
subscriber observations and navigation differences block adoption. The
prototype supports at most 256 pending entries in a synchronous inbox action.
Its schema, worker, and recovery cron run only on the disposable deployment.

To reproduce the pre-count baseline, copy `sharedSends.ts`,
`sharedSendsFixture.ts`, `sharedSendsReport.ts`, `notificationBatch*.ts`,
`clients.ts`, `deployment.ts`, and `report.ts` into the corresponding paths in
a worktree at the pre-count revision and run
`bun run test:perf shared-sends --baseline` there. The flag skips the activity
and scheduled variants and checks that require the unread count table. It writes
`test-results/perf/shared-sends-baseline.json`.

## Tool-turn provider setup performance

Run `bun run test:perf tool-turns` against a disposable local Convex
deployment. The suite runs production provider setup with 16, 128, and 512
completed messages, both for an initial request and for a request followed by
five synthetic tool results. Each turn runs in one Convex action. The fixture
inserts settled tool results between setup calls and checks that the provider
request retains the current input and all tool exchanges while trimming older
turns to the configured context budget. A separate verification turn in each
scenario compares every prepared provider message against a full history read.

The report at `test-results/perf/tool-turns.json` includes p50 and p95 setup
latency and document and byte counts for history and stream context queries.
It reports values per step and totals per turn. The suite checks that
follow-up history reads stay flat as the transcript grows and that the
512-message turn reads at least 75% fewer history bytes than six full reads.
Setup timing excludes fixture writes and provider calls and is report-only.

## Active streaming performance

Install Chromium with `bun x playwright install chromium`, then run
`bun run test:perf active-streaming`. The suite sends real chat turns through
a disposable Convex deployment and a loopback HTTP provider. It runs quiet
Stop, slow completion, fast completion, and Stop during fast output at 1, 4,
and 8 concurrent streams, with one warm-up and five measured batches per case.
Chromium measures first visible text and gaps between rendered updates for
fast completion and slow output stopped through the composer. Both cases use
one foreground chat and up to seven background clients.

The report at `test-results/perf/active-streaming.json` includes achieved
concurrency, p50 and p95 subscription and rendering latency, Stop
acknowledgement and provider disconnect, and Convex function-log counts.
It reports cache hits, transaction retries, and document and byte work per
function and per provider-active stream-second. Polling and successful
partial patches have their own rate, with terminal writes shown separately.
Timing is report-only. Incorrect or missing output, late changes to stopped
text, missing provider cancellation, and fast chunks that are not coalesced
fail the run. The full run takes several minutes and uses synthetic accounts
and credentials.

## Session memory profile

With Chromium installed, run `bun run test:perf memory` on Linux. Each cycle
opens a chat in the same Chromium tab, sends through the composer, and runs
three other authenticated streams in independent sessions. The disposable
sidecar captures and seals four disjoint fixture workspaces during the same
cycle. Each workspace starts with 100 files of 1 KiB and receives one edit.
The browser returns to a draft and the benchmark disconnects the observers
before sampling settled memory. Run this separately from latency benchmarks.

The report at `test-results/perf/memory.json` gives a warm baseline, 12
measured cycles with sampled peaks and settled values, and idle samples at
10 seconds and after the five-minute client query-cache expiry. RSS is
summed across each process tree, including Convex's executor and Chromium's
renderer. Shared pages can count more than once. Tab heap and DOM counts
come from Chromium, with a garbage collection before the idle samples.
Server processes use their normal garbage collection. The benchmark
keeps the generated sessions and checkpoint records during the run, so
retained process memory can include caches. Values are report-only.

## Editor performance

Run `bun run test:perf editor` to measure native TypeScript completion and
diagnostics, plus ESLint diagnostics, after unsaved TSX edits. The probes cover
toolkit bindings and the chat session view. The report at
`test-results/perf/editor.json` gives the first request and warm p50/p95 for each
operation. The run verifies that the expected completions and diagnostics
arrive. Timing is report-only.

## CI

PRs run smoke, lint, typecheck, and build. Manual CI dispatch selects a Bun suite
(`smoke`, a feature, or `all`) and can independently enable all browser tests.
Only browser runs install Chromium/WebKit dependencies. Tagged releases run
`test:all` before publishing.

The **Native shell sandbox** workflow runs on PRs that change the sandbox, its
tests, or its build and release inputs. It checks the native backends and Docker
fallback and uses the Linux x64 and arm64 helper bundles to build and verify the
release archives. To run these checks before tagging a release, use
**Run workflow** under **Native shell sandbox** in GitHub Actions. Publishing
still starts when a version tag is pushed.

On CachyOS and other Arch-based systems, run `bun run test:browser <feature>`
with a local Docker daemon accessible to your user. For headless runs that
include WebKit, the runner uses the Docker image matching the installed
Playwright version. Docker pulls the image on first use. Use `--project chromium`
to run Chromium locally and `bun x playwright install chromium` to install it.

On supported Linux distributions, install browsers and host dependencies with
`bun x playwright install --with-deps chromium webkit`. Browser flags pass through,
for example `bun run test:browser editor --project chromium --workers 2`.
