# AGENTS.md

This file provides guidance for AI agents working with this project.

## Important

To protect the user's privacy, avoid reading sensitive files like `.env` or any
file that might contain sensitive information. If you need specific information,
ask the user instead.

## Preferred Tools

- `bun` for package management and running scripts
- `eslint` for linting
- `dprint` for formatting (slowly replacing `prettier`)

The `package.json` contains most scripts you will need, including running tests.

## Scripts

- `bun lint [paths]` - ESLint linting; pass paths for a focused run
- `bun typecheck` - TypeScript 7 type checking
- `bun format <paths>` - dprint formatting (requires args)
- `bun test` - Run the small smoke suite
- `bun run tests <feature>` - Run a feature's Bun tests (see `tests/README.md`)
- `bun run test:all` - Run all Bun tests; browser tests remain separate
- `bun run test:browser <feature>` - Explicitly run a feature's browser tests
  (WebKit uses Docker automatically on some systems)
- `bun codegen` - Skip this; the server runs on hot reload

## Coding Principles

### Core Philosophy

We deeply care about the maintainability, scalability and extensibility of our code.
Write code that makes its intent clear and never rush the implementation. The following
principles are important:
- **KISS** - Keep It Simple, Stupid. Simplicity over cleverness.
- **DRY** - Don't Repeat Yourself. Extract common patterns into reusable functions.
- **SoC** - Separation of Concerns. Each module/file does one thing well.
- **SOLID** - Design patterns that lead to maintainable code:
  - Single Responsibility: one reason to change
  - Open/Closed: open for extension, closed for modification
  - Liskov Substitution: subtypes must be substitutable
  - Interface Segregation: small, focused interfaces
  - Dependency Inversion: depend on abstractions, not concretions
- **NEVER** apply band-aids or quick fixes, always investigate the root cause of a problem.

### Code Structure

- File size: ~300-500 lines max. Split if approaching ~500
- Function size: ~30 lines max. Extract into helpers
- If you're using relative paths with more than 2 dot segments, use a path alias instead
- Do not use `index.ts`; existing barrels are deprecated so do not rely on them
- Keep heavy exports out of barrels and lazy load when needed
- Shared code/types go in the `core` package

### Code Style

- If a line is slightly longer than 80 columns, use `// dprint-ignore` on the previous line
- Group together related logic and add spacing where it would make the code easier to read
- Add proper spacing between functions, classes, types, etc
- Extract long destructured fuction signatures into dedicated types
- Extract long inline types into top-level types
- Avoid multiline expressions in conditional statements/loops and assign them to variables first
- Try to keep the code human readable by using common code conventions

### Specific Instructions

1. **Before writing code**
  - Check existing patterns in the codebase
  - Use existing libraries/utilities
  - Suggest new libraries if they would improve the code

2. **When refactoring**
  - Identify distinct responsibilities
  - Extract each to its own module with a descriptive name
  - Move related logic together
  - Before finishing, review the diff for compound conditions, deep nesting,
    repeated policies, and duplicated actions. Simplify these using existing
    domain helpers, and run the relevant behavior tests.

3. **When writing functions**
  - Keep them small and focused
  - Always extract repeated patterns into reusable helpers

4. **When writing comments**
  - Aim for one-line JSDoc comments where it matters, use @tags when it makes sense
  - If a line of code isn't obvious, comment what it does but keep the comment short
  - Multiline comments are justified when the code is complex or needs important info/notes
  - Comments must be easy to understand and convey essential context to the reader
  - Function comments should explain what the function does, which usually means
    starting with a verb

5. **React & UI**
  - React components should be pure and reusable.
  - Split large JSX into smaller self-contained components where possible.
  - Always think outside of React before trying to implement a solution with it.
  - Try to reuse existing primitives in the project, or create new reusable ones
    when needed.
  - Business logic should not be tied to React components. React is merely a
    presentation layer.
  - Keep UI logic separated from business logic.
  - This project uses BaseUI instead of Radix. The key difference is the `render`
    prop instead of `asChild`.
  - Don't use `forwardRef`, just pass refs as props (React 19+).
  - Prefer `RippleButton` over `Button` in most cases, save for very small buttons.
  - Do not use ugly plain text "Loading…" placeholders that can appear out of place

6. **Convex**
  - Use camelCase for Convex file names, otherwise they'll be rejected.
  - Query, mutation, and action handlers should be thin wrappers around
    business logic. Group related model modules in domain folders under
    `model/`, including workflows that only actions call.
  - On the client, always use query/mutation hooks and avoid non-reactive calls.
  - Whenever possible, use Convex's Infer to infer types from validator objects
    instead of rewriting a separate type.
  - For handlers with more than 2 args, don't inline them; write a validator in
    the appropriate domain module under `validators/`.
  - Export inferred types next to their validators and import them directly
    from the defining validator module. Keep model-specific shapes in the
    owning domain.
  - Use the `error()` utility function in `errors.ts` to throw server-side errors.
  - Prefix all internal queries, mutations and actions with an underscore (e.g. \_save).
  - Use dynamic imports in Convex actions (NOT queries/mutations) to avoid
    memory carry-over errors.
  - Register actions under `actions/` and preserve established function paths.
    Keep Node-only helpers in separate model modules with `'use node'` and
    load them dynamically from Node action handlers. Keep HTTP route
    registrations in `http.ts` and their domain handlers compatible with the
    default Convex runtime.
  - We have `convex-helpers`, always check if it offers a solution to a complex
    db-related issue before implementing your own.
  - A schema change that an existing database can't satisfy needs a migration
    listed in `releaseMigrations` (`model/migrations/release.ts`). Keep the
    migration runner and launcher-facing registrations in `migrations.ts`.

7. **Sidecar Server**
  - The sidecar currently doesn't support hot-reloading. If you make changes to
    it, remind the user to restart it.

8. **General rules**
  - Prefer the APP_ID/APP_NAME constants over hardcoding them everywhere.

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

<!-- prettier-ignore -->
If your user has no Convex account, `npx convex dev` runs a backend on this
machine only. To put the app online without an account, follow
`node_modules/convex/docs/auth.md`.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->

## Testing

- Choose tests by risk, not by the size or existence of a code change. Do not
  automatically add tests for every feature or edit. Cosmetic changes,
  straightforward wiring, and behavior already adequately covered usually need
  no new test.
- Add or extend focused tests for meaningful business logic, regressions,
  authorization, data integrity, lifecycle transitions, and concurrency. Prefer
  the lowest practical layer; add higher-level coverage only when it verifies
  additional behavior or wiring.
- Check the owning suite and existing fixtures before adding a test. Extend an
  existing case when it protects the same behavior. Avoid exhaustive permutations,
  implementation snapshots, CSS/string assertions, and large harnesses for small
  changes. Keep distinct safety and regression cases.
- Put new tests in `tests/features/<feature>/`, using the primary behavior under
  test to choose ownership. A dependency on another feature does not make its
  entire suite relevant. Keep shared fixtures in `tests/helpers/` or `tests/setup/`.
- During development, run the relevant file or feature suite. Run smoke tests for
  shared changes, and broaden verification when affected behavior or unresolved
  failures warrant it. Full Bun and browser runs are explicitly invoked; do not
  routinely run them for unrelated changes.
- Keep `tests/smoke/` small. Adding a feature does not automatically expand it.
  Reuse existing smoke cases in feature runs instead of duplicating them.
- Prefer readiness signals over fixed sleeps. Keep real process/browser tests
  when that behavior matters, scoped to their opt-in suite. Do not shorten
  production timeouts or add retries to make tests pass faster.
- Restore mocks, timers, and environment/global changes in teardown. Prefer
  focused spies over replacing shared module barrels; tests must not depend on
  file order.
- Report what was tested and any relevant verification gaps. See
  [tests/README.md](tests/README.md) for ownership and focused commands.

## Documentation

Refrain from adding new docs or altering the contents of existing ones without
the developer's explicit consent, especially when opening a PR. This rule does
not apply to docs in the `tests/` folder, or the PROJECT_ANALYSIS.md file.

For agent-facing documentation and a thorough analysis of this project, maintain
a PROJECT_ANALYSIS.md file and update it when making important changes that are
worth documenting. However, this file is meant to hold information about Corvori
exclusively, don't use it as your memory bank or to keep track of every little
change you make. Keep the file concise and as a clean reference for other
contributors so they can quickly understand the whole codebase, how the application
is structured, and how it works by just reading the analysis file.
