# Corvori Documents preview

Set `VITE_DOCUMENTS=true` when starting or building the client. The Convex backend
must include the additive schema and document handlers. The flag hides the UI.
Document access is authorized separately on the server. Chat Reword works with
the flag off.

## Trying the feature

- Open Documents from the rail. Create a page and use the plus beside a tree
  entry to add a child. Search the sidebar by title, short title or preview.
  Clearing the search restores the branches you had open.
- Drag a page you own by its title or use the grip on touchscreens. Drop on a
  row's middle to nest it, near either edge to reorder it, or on the **Pages**
  heading to move it back to the top level. With a page link focused, use
  Alt/Option + Up or Down to reorder and Left or Right to change its level.
  Moving into or out of a shared branch can change who has access. A change
  in membership starts a fresh page conversation.
- Right-click or long-press a page in the sidebar for the same actions as its
  three-dot menu. Rename the page or choose an emoji or short text as its icon.
- Owners can archive a page and its subpages. In **Archive**, choose **Restore**
  or **Delete forever** from the list or grid. Confirming deletion removes the
  whole branch, including checkpoints and document chats. Separate copies keep
  their text and media.
- Set a short title in page settings to show a chapter number in navigation and
  a distinct title on the manuscript. Set a default agent and writing guidelines
  on a parent to reuse them on descendants with a common audience.
- Press Enter to split a paragraph into two blocks or Shift+Enter to start a
  new line in the same block. Hover over a block to reveal its drag handle.
  On touchscreens the handle follows the active block.
  Enter creates the next list item or unchecked task. Press Enter on an empty
  item to leave the list. Type `/` at the start of a block for insertion commands.
  Use Alt+Shift+Up or Down to move a block.
- Select a passage and choose **Reword**. Type instructions in the inline bar
  and press Enter. The preview streams in place. Compare it with **Show original**,
  edit the prompt, retry, or accept. Escape dismisses the preview. Only accepted
  text becomes part of the shared document. Use Ctrl/Command+Enter at the cursor
  to continue writing and Tab to accept the continuation.
- A share link grants editing access to a branch. Rotating or revoking the link
  prevents new joins. Remove a member at the original grant to end access.
  Changing the audience retires the shared conversation to avoid exposing old
  context. The next agent request starts a new conversation.
- In an ordinary session, enable **Search documents** for discovery and
  **Delegate tasks** for the built-in document role. Type `@doc/` with the
  configured agent active, or paste a document link. In group chats only
  common pages are eligible. The agent can request one immediate capture per
  delegated task. Other content changes appear for review.
- Drag either panel divider or focus it and use the left and right arrow keys
  to resize. Widths are remembered per account. Narrow workspaces use drawers.
- Select an agent in the sidebar and send a message to start the page's
  conversation. Sending waits for pending saves. The agent receives a short
  preview and counts for the open page and can read the full text in sections.
  Ask it to revise a passage or continue the story to get a suggested edit.
  Accepting a suggestion can add several paragraphs in one undoable change.
  Ask for a draft in chat to keep it out of the document. Use **Open conversation**
  for the full-width view.

## Writing assistance

Open **Page settings → Writing settings** to choose your model, reasoning effort
and context limits. The defaults use all the available context. Continue,
Reword and Insert read the model's sampling and output settings. With no
explicit output limit, the provider chooses the maximum. The context estimate
reserves up to 4,096 tokens or a quarter of the model window, whichever is
smaller. Use smaller context limits to control input costs.

Your account's preferences inherit through parent pages on this device.
**Reset to inherited** removes local overrides. Owners can pin reference
pages and opt into previous chapters in tree order. Only pages accessible to
every collaborator are eligible. Pinned pages are included once. The last
generation inspector distinguishes approximate token budgets from provider
usage and cache reads.

Generation waits for pending saves. The server reads authorized chunks around
the caret without expanding the viewport. Once preceding context overflows,
it keeps about 80% and grows from the same block until it needs to roll again.
Stable instructions, references and completed text precede each writing request.
Cache availability, retention and billing depend on the provider.

Continue asks for an exact echo of up to about 24 tokens before the caret.
The echo is hidden. At a word boundary, **Add space** or **Remove space**
changes only the suggestion. Accepting without adjustment preserves the
model's spacing, including a partial word. A mismatch triggers one extra provider request without
the echo, which may incur charges. Review suspected repetitions in the inline
correction field. Dismissal discards the preview. A request already running
on the provider may still finish.

## Design references

Compare at 1453 × 1082 with [the library](library.png) and
[the editor](editor.png). The browser fixture renders the workspace in isolation,
reserves space for the rails and substitutes a plain cover. It exercises layout
and interactions without private images or live accounts.

## Synchronization and recovery

The [Convex ProseMirror component](https://github.com/convex/prosemirror-sync)
was reviewed at the API level. Its per-document version and step model would
still require coordination for multiple independently loaded chunks. The preview
uses a custom adapter. A head points at immutable chunks with block indexes,
outline and counts. A changed chunk gets a new identity. A replace step is
applied against the expected revision when it reproduces the changed content.
Other changes send structured blocks. Large replacements stage groups, then
publish the ordered references together. Unpublished groups expire.

The editor loads a window with neighbors, rebases unsaved changes by node ID
and keeps a per-account, per-page, per-tab IndexedDB draft. Conflicting edits
require choosing a version. Use a named checkpoint before a large rearrangement.
A restored checkpoint is published as a new revision. The editor uses a custom
measured window. Select all and export currently materialize the manuscript.

## Verification

Run `bun test`, `bun run tests documents`, `bun run test:browser documents` and
`bun run test:browser editor --grep reword`. The Documents browser suite covers
a large prose window, a second editor on a shared fixture, widget state,
selection replacement, navigation, responsive panels, cross-chunk copying,
deletion and undo, block dragging and recovery after an interrupted save.
Browser output includes
the rendered library and editor screenshots. The transaction benchmark excludes
network, saving, layout and paint.

Keep the preview gated pending live Convex multi-tab and provider testing,
cross-window composition, clipboard and undo stress testing, mixed-media scale
testing, and full-shell visual and accessibility checks. Automatic capture relies
on the orchestrator and delegate identifying an explicit single-item request.
Review very large agent edits in sections. Proposal application and linked-page
resolution can still read a complete document. Markdown export preserves widget
source as fenced text. Imported executable code requires explicit widget insertion.
