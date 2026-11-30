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

- `bun lint` - ESLint linting
- `bun typecheck` - TypeScript type checking
- `bun format <paths>` - dprint formatting (requires args)
- `bun test` - Run the small smoke suite
- `bun run tests <feature>` - Run a feature's Bun tests (see `tests/README.md`)
- `bun run test:all` - Run all Bun tests; browser tests remain separate
- `bun run test:browser <feature>` - Explicitly run a feature's browser tests
  (WebKit uses Docker automatically on some systems)
- `bun codegen` - Skip this; the server runs on hot reload

## Coding Principles

### Core Philosophy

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
- `index.ts` files should only ever be used as barrels
- Keep heavy exports out of barrels and lazy load when needed
- Shared code/types go in the `core` package

### Code Style

- If a line is slightly longer than 80 columns, use `// dprint-ignore` on the previous line
- Group together logically similar lines of code with proper newline spacing
- Always add proper spacing between functions, classes, etc
- Extract long destructured fuction signatures into dedicated types
- Extract long inline types into top-level types
- Avoid multiline expressions in conditional statements/loops and assign them to variables first
- Try to keep the code human readable by using common code conventions

### Conditions and lifecycle checks

- Express business rules by name. Conditions combining several independent
  concerns (existence, ownership, lifecycle phase, attempt, reservation)
  should use focused guards or domain helpers.
- Use early returns for independent rejection cases. Keep related checks
  together when they express one clear rule.
- Extract repeated policies into named predicates or assertion helpers in
  the existing domain module. Preserve TypeScript narrowing where useful.
- For a condition used once, prefer a descriptive local boolean when it
  makes the intent clearer. Avoid vague names like `valid` or `eligible`
  when a specific name such as `reservationExpired` explains the rule.
- Do not merely move a long condition into a helper or variable. Make its
  purpose clear and separate unrelated responsibilities.
- Avoid extracting trivial comparisons or adding generic guard frameworks.
  Prefer the smallest abstraction that makes the calling code readable.
- During refactors, preserve check ordering, short-circuit behavior, error
  responses, and concurrency safeguards.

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
