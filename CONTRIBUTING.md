# Contributing to Eugenia

## Setup

```sh
git submodule update --init   # MooD, in mood/
pnpm install                  # also builds MooD
pnpm --filter @openeugenia/web exec playwright install chromium   # for the end-to-end tests
```

## MooD

Eugenia is built on [MooD](https://github.com/openEugenia/MooD), a git submodule in `mood/`. What does
not concern knowledge, flashcards or mastery belongs there.

The packages use what MooD **builds** (`mood/dist`): after a change in `mood/src`, run
`pnpm --filter @openeugenia/mood build`. Its changes are committed and pushed in its own repository
first; the commit of Eugenia that needs them then points to that commit (`git add mood`).

## Conventions

- **Strict TypeScript** everywhere (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`), relative
  imports with the `.ts` extension.
- **`core` depends on neither the browser nor Node**: POSIX paths, WebCrypto, no I/O. File access
  goes through a reader (`readText`) provided by the caller.
- **Interface, messages, comments and documentation in English.** User-facing texts explain the
  rule being applied (visibility, conflict, local AI…). Eugenia answers in the language of the
  content or of the user.
- **Written files stay readable by hand**: stable key order, no empty value, Markdown content
  preserved (links are rewritten without reformatting the rest).
- **No private content must ever reach the public repository**: any change to publication comes
  with a test in `packages/core/test/publish.test.ts`. Private sources only publish their
  bibliographic record (an allow-list of fields).
- Formatting: `pnpm format` (Prettier).

## Tests

| Command | Scope |
|---|---|
| `pnpm test` | Vitest: `core`, `ai` (simulated providers), `cli` (temporary git repositories), `web` (synchronization logic). |
| `pnpm test:e2e` | Playwright on the built app; GitHub (REST, GraphQL, raw, commits) and the Claude API are simulated in memory (`packages/web/e2e/fakes.ts`). |
| `pnpm test:live` | Vitest against real AI APIs (`packages/ai/test/live/`): OpenAI-compatible provider, quiz evaluation, embeddings and the indexing of a source (default indexing model), with Mistral. `MISTRAL_API_KEY` key read from the `.env` file at the root (ignored by git); without a key, the tests are skipped. Outside CI: slow and subject to the quotas of the key. |

## Prompts

The prompts are in `packages/ai/prompts/*.md` and embedded in
`packages/ai/src/prompts/defaults.generated.ts`. After a change:

```sh
pnpm --filter @openeugenia/ai prompts
```

A test and the CI check that the embedded module is up to date.

## Storage format

The files of a wiki are described in [docs/format.md](docs/format.md), and their classes in
`packages/core/src/classes.ts`. A change that this version of Eugenia could not read in an existing
wiki comes with a new `FORMAT` and its conversion (`packages/core/src/migration/`).
`packages/cli/test/fixtures/` holds wikis of format 2, as earlier versions wrote and published them:
never change these files.

## Demo wiki

`examples/demo-wiki` is used by the CLI and end-to-end tests. Its sub-wiki descriptions store the
fingerprints of the pages they were made from: after changing a page, regenerate them (`eugenia
summarize examples/demo-wiki`) or update their `made_from`, so that `eugenia validate` and the tests keep
seeing them as fresh.

## Versions

A version is released by a `vX.Y.Z` tag: the CI builds and deploys the app to GitHub Pages. The
`v1` major tag of the publication action follows the latest compatible version.
