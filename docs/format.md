# Storage format of an Eugenia wiki

An Eugenia wiki is an ordinary git repository: folders and Markdown files with a YAML
frontmatter. The app never shows these files, but they stay readable and editable by hand.
`eugenia validate` checks a repository edited outside the app.

This document describes version 3 of the format. Since this version, a wiki is a
[MooD](https://github.com/openEugenia/MooD) repository: each file is a **node** of a tree, whose
`type` names its class. The classes of a wiki (`Category`, `Knowledge`, `Flashcard`,
`Reference`…) are defined in [`packages/core/src/classes.ts`](../packages/core/src/classes.ts).

A wiki in format 2 must be converted before it is used (§Converting a wiki of format 2).

## Tree

A wiki has three spaces, each in its own folder (configurable, §Configuration):

```
.notes/
  config.yml                 wiki configuration
  prompts/<name>.md          optional overrides of Eugenia's prompts
wiki/                        the wiki: categories, atomic knowledge, flashcards
  index.md                   the root page: the global wiki
  _summary.md                description of the global wiki (private scope)
  _summary.public.md         description of the global wiki (public scope)
  _embedding.json            embedding of the page (semantic search, never published)
  religion-and-beliefs/
    index.md                 a category
    _summary.md
    lilith/
      index.md               an atomic knowledge item
      what-is-the-name-of-the-female/
        index.md             a flashcard on this knowledge item
library/                     the library: the references, flat
  index.md                   the library itself
  article-on-lilith/
    index.md                 a reference (filed in a category of the wiki)
    article.pdf              its personal file (never published)
    _knowledge.md            knowledge to extract, proposed by its index
    _index/                  its index: a tree of the sections of its content
      index.md               summary of the reference
      origins/
        index.md             a section (its subsections are in subfolders)
        _knowledge.md        knowledge to extract from this section
discussions/                 discussions, questions, quizzes and quick notes
  2026-11-14-0830-51-pegasi-b/
    index.md                 a discussion
    1/
      index.md               its first message
      1/index.md             an answer to this message
```

- **Every node is a folder containing an `index.md`**, whether it has children or not. Its
  children are in its subfolders.
- **Wiki**: a category contains subcategories and knowledge items; a knowledge item only contains
  flashcards; a flashcard contains nothing. `validate` reports misplaced pages.
- **Library**: a flat list of references, directly under `library/`. Each reference is **filed** in a
  category of the wiki by its `category` field (§Common hierarchy): the files do not move.
- **Discussions**: one folder per discussion, directly under `discussions/`; each message is in
  the folder of the message it answers (§Discussions).
- Names starting with `_` or `.` are reserved for the app and are not nodes. Those starting with
  `_` hold what is **derived** from the node of the same folder.
- A folder without `index.md` that contains pages is shown as a category (reported by
  `validate`).
- The other files of a folder are **attached files** of its page.
- Order of children: `order` field, then title (alphabetical order).
- No maximum depth or width in the wiki.

### Folder names

Derived from the title: lowercase, without accents, non-alphanumeric characters replaced with
`-`, truncated to 32 characters without cutting a word when possible, `-2`, `-3`… suffix on
collision. When the title changes, the app renames the folder and rewrites
the incoming links (in all three spaces) in the same commit; the `id` never changes.

## Pages (`index.md`)

```yaml
---
id: 01M6DP0H707WPFZNQATGBZG5SB   # ULID, stable
type: knowledge                  # category | knowledge | flashcard | reference | library
title: Lilith
visibility: public               # public | private; inherited from the parent if absent
tags: [mythology]
order: 10                        # optional
created_at: 2026-11-02T08:29:00Z
modified_at: 2026-11-02T08:29:00Z
---
```

An unknown `type` is reported. Unknown keys and comments are kept.

### Categories

The body is a free introduction text (CommonMark and GFM), optional. A category with children is
a **sub-wiki**, described by Eugenia (§Descriptions).

When knowledge is extracted from a document, Eugenia looks at the existing categories and at
all the items of the document together, and proposes the categories that group them best, as
Wikipedia would: existing categories when they fit exactly, otherwise new categories (possibly
nested) under the most specific existing one. The user reviews them before the single commit
that creates the categories and the knowledge.

### Atomic knowledge

```yaml
type: knowledge
extracted_from: 01M6BK4140P9T3R69AH4Y8K1PA   # originating reference or discussion (optional)
references:
  - 01M6BK4140P9T3R69AH4Y8K1PA             # a reference of the library
  - reference: 01M6DKS4209DK53G50GBPV3WD6  # the same, with the place where it says it
    locator: p. 12                         # page, chapter, timestamp…
  - description: Lecture at the Royal Institution   # something that is not in the library
    url: https://example.org
```

```markdown
**Lilith** is a female demon of Jewish tradition, inspired by a deity of Mesopotamian origin.

## Notes
See also [the Black Moon](../../science/astronomy/black-moon/index.md).
```

The body starts with the **statement**: a simple, precise text, understandable without context.
The **bold** part is the learning target. Free sections (`## Notes`…) may follow. The category of
a knowledge item is its position in the tree. A knowledge item without any reference is marked
**"needs a reference"**.

### Flashcards

A flashcard is a subpage of a knowledge item, which it tests. A knowledge item can have several.

```markdown
---
id: 01M6BC89W0J04TZ0V9ZXT186H6
type: flashcard
title: What is the name of the female demon of Jewish tradition, inspired by a deity…
created_at: 2026-11-02T08:30:00Z
modified_at: 2026-11-02T08:30:00Z
---

## Question
What is the name of the female demon of Jewish tradition, inspired by a deity of Mesopotamian origin?

## Expected answer
Lilith
```

The title is taken from the question. A flashcard does not write a `visibility`: it follows its
knowledge item's. Unknown sections are kept. The headings of wikis written in French
(`## Réponse attendue`, `## Connaissance`) are also read. Mastery is not stored: it is
recomputed, flashcard by flashcard, from the quizzes.

### References

A reference of the library (a book, an article, a website…):

```yaml
---
id: 01M6BK4140P9T3R69AH4Y8K1PA
type: reference
title: Article on Lilith
kind: article          # book | article | website | video | audio | document | other
authors: [Jane Doe]
published_at: "2019"   # date or year, free text
url: https://example.org/lilith
file: article.pdf      # attached personal file, never published
category: 01M6B8TE80FWZWZ9A13320JP2Z   # wiki category it is filed in (optional)
visibility: private
---
```

The body (excerpts, summary, reading notes, or the text of an imported PDF) is the text Eugenia
indexes and extracts knowledge from. The page of a reference lists the knowledge items that cite it
(`references`) or were extracted from it (`extracted_from`), and shows its index.

`category` is the identifier of the wiki category the reference deals with. Without it, or if it
does not name a category (reported by `validate`), the reference is at the root of the wiki.

A private reference is published as its **bibliographic record** only: `id`, `type`, `kind`,
`title`, `authors`, `published_at`, `url` and `visibility: private`, without body, personal
file, tags or other keys (§Generated public repository).

## Common hierarchy

The three spaces form a single tree, the **common hierarchy**: the wiki gives the structure, and
the library and the discussions are placed in it, by identifier.

- A **reference** is filed in the category named by its `category` field (the root by default).
- A **discussion** is placed under the page it is about (`about`), otherwise at the root. A discussion started from a flashcard is placed
  under its knowledge item.

The files never move: renaming or moving a category does not touch its references or discussions.
Deleting a page moves up what was placed in it: its references are filed in its parent category,
its discussions are attached to its parent (or, for a reference, to its category).

Eugenia searches every element of the hierarchy together (categories, knowledge items, references
and the sections of their index, discussions); quizzes are left out, since they hold the user's
attempts, right or wrong.

## Index of a reference

The `_index/` folder of a reference holds its **index**: a knowledge tree that describes the whole
content of the reference, generated once by a model, then read at low cost to answer questions.
`_index/index.md` sums up the reference:

```markdown
---
type: summary
model: mistral-small-latest
generated_at: 2026-11-23T16:40:12Z
made_from:                                 # fingerprint of the text that was read
  01M6G9KPP03D31H8CGR4EZWQ50: 4c1d2e9
---

An article about the astrological concept of the Black Moon, defined as the apogee of the Moon's
orbit around the Earth…
```

The other nodes are its **sections**, one folder each, subsections in subfolders. A section,
`_index/mean-and-true-black-moon/index.md`:

```markdown
---
id: 01M6G9KPP0DGR5NYKDDRDFGCGY
type: section
title: Mean and true Black Moon
order: 2
created_at: 2026-11-23T20:15:48Z
modified_at: 2026-11-23T20:15:48Z
---

Astrologers compute the Black Moon in two ways: the mean Black Moon (averaged orbit) and the
true Black Moon (actual orbit).
```

Beside a reference or a section, `_knowledge.md` holds the **knowledge to extract** from it:

```markdown
---
type: knowledge-proposals
model: mistral-small-latest
generated_at: 2026-11-23T20:15:48Z
made_from:
  01M6G9KPP0DGR5NYKDDRDFGCGY: a85009d
---

### Black Moon as the apogee of the Moon's orbit
The **Black Moon** is a point in the Moon's orbit around the Earth: its apogee.

- Question: What is the Black Moon in astronomical terms?
- Answer: The apogee of the Moon's orbit around the Earth.
```

- The body of a section is its self-contained **description** — what the reference says at this
  place: up to about a hundred words when the reference develops the part, never more than the
  reference says.
- `_knowledge.md`: one `###` heading per knowledge item (its title), its statement (the learning
  target in bold), then its first flashcard (`- Question:` and `- Answer:`). This knowledge is
  only **proposed**: it enters the wiki when the user adds it (one item, or all of them, from the
  reference page or a section), as knowledge items citing the reference (`references`,
  `extracted_from`), each with its first flashcard, in the category of the reference or below it. A
  knowledge item of the wiki extracted from the reference with the same title marks the proposal as
  added.
- The sections are ordered by `order`. A section has its own identifier, kept when the reference is
  indexed again if it is still there: discussions and answers can refer to it. In the addresses
  of the app, it is named by its folder path (`mean-and-true-black-moon`, `origins/lilitu`).
- Text sent to the model: `# <title>`, the authors and the publication date, then the body in
  Markdown (its headings show the plan of the reference, which the tree follows); the URL is left
  out, so that the model reads the text instead of recalling the page. The index is **stale**
  when the fingerprint of this text (§Derived files) differs. The model only writes what the
  reference says, and the app checks it: a proposed knowledge item, or a sentence of a description,
  whose content words are mostly absent from this text is dropped. A long reference is read in
  parts, whose main topics are then gathered.
- Generated by the app (automatically for a new or changed reference, on its page, or in the
  background from Eugenia's tasks) or by `eugenia index`, with a Mistral model of your choice
  (Mistral Small without reasoning by default; Mistral Large, Mistral Small with reasoning,
  Ministral 14B and 8B). A new index replaces the previous one: its sections that no longer exist
  are deleted.
- The sections are not pages of the library. They can be edited by hand, like any file.
- The index of a public reference is published with it, without the proposed knowledge; the index of
  a private reference never is.

## Derived files

The descriptions, the indexes and the embeddings are **derived**: they can be computed again from
the rest of the wiki. Each of these files says what it was made from:

- `model` and `generated_at`: the model that produced it, and when;
- `made_from`: the **fingerprint** of each text it was made from — the first 7 characters of its
  git blob SHA —, by identifier of the node.

The file is **stale** when one of these texts changed, was added or was removed.

## Sub-wiki descriptions

`_summary.md` (private scope: all children) and `_summary.public.md` (public scope: public
children only), in the folder of the described page:

```yaml
---
type: summary
model: claude-opus-5-5
generated_at: 2026-11-15T09:00:00Z
locked: true         # written by the user: Eugenia does not replace it (optional)
made_from:
  01M6B5CJM0EDQQYQ3XR5ZN1ACK: f05eda9    # the page itself
  01M6B8TE80FWZWZ9A13320JP2Z: 14afef8    # a child
---

Text of the description…
```

- The fingerprint of a child is that of its description of the same scope if it has one,
  otherwise that of its title, tags and content: moving a page or changing its visibility does not
  make a description stale, unless the page enters or leaves its scope.
- Staleness goes up to the ancestors, except through a locked description.
- Regeneration goes from the deepest nodes to the root.

## Embeddings (semantic search)

`_embedding.json`, in the folder of a node, sums up its meaning as a vector, for the app's search
"by meaning" and for Eugenia's search across the hierarchy. It is computed by the app or by
`eugenia embed` (Mistral `mistral-embed` by default, or any OpenAI-compatible provider).

```json
{
  "type": "embedding",
  "model": "mistral-embed",
  "generated_at": "2026-11-18T13:54:22Z",
  "made_from": { "01M6DP0H707WPFZNQATGBZG5SB": "2f6e197" },
  "encoding": "int8",
  "scale": 0.00076,
  "vector": "7SUl8vw+DsML8e0q…"
}
```

- Indexed nodes: categories, knowledge items, references and the sections of their index, discussions
  and each of their messages. Flashcards are not: they repeat their knowledge item. Quizzes are
  not either: the answers they hold may be wrong.
- Text sent to the model: title, authors (references), tags, then content as plain text; for a
  section, where it is first (`Library › Article on Lilith › Origins`). Neither the other keys nor
  link URLs: moving a page or changing its visibility does not make its embedding stale.
- The embedding is **stale** when the fingerprint of this text or the model differs; an embedding
  from another model is never compared with the query.
- `vector`: components quantized to signed 8 bits (base64), to multiply by `scale`.
- The file follows its node when it is renamed or moved, and disappears with it. It is **never
  published**, not even for a public page: it is computed on the content of the private
  repository.

## Discussions

A discussion is a folder of `discussions/`, named `<date>-<time>-<title>` (UTC). Its messages form
a **tree**: each message is a folder, named by a number, in the message it answers. A discussion
can branch: another question about the same answer, another answer of Eugenia to the same question.

```
discussions/2026-11-17-1000-lilith-and-the-black-moon/
  index.md            the discussion
  1/index.md          a question of the user
  1/1/index.md        Eugenia's answer
  1/1/1/index.md      a first reply to it
  1/1/2/index.md      another one
```

```markdown
---
id: 01M7M5B1J0PEDWGMZ3DSBZ4N8W
type: discussion
kind: question                           # question | note; absent for a free discussion
title: Lilith and the Black Moon
about: 01M6DP0H707WPFZNQATGBZG5SB        # the node being discussed
scope: 01M6B8TE80FWZWZ9A13320JP2Z        # what Eugenia reads, if it is not the tree of `about`
visibility: private
created_at: 2026-11-17T10:00:00Z
modified_at: 2026-11-17T10:00:12Z
---
```

A message, `1/1/index.md`:

```markdown
---
id: 01M7M5BD9GM2V52R6RV8Z58GDS
type: message
author: ai                               # user | ai
based_on: [01M6DP0H707WPFZNQATGBZG5SB]   # what this answer relies on
created_at: 2026-11-17T10:00:12Z
modified_at: 2026-11-17T10:00:12Z
---

Your wiki says that [Lilith](../../../../wiki/religion-and-beliefs/lilith/index.md) is…
```

| Type | Use |
|---|---|
| `type: discussion` | Free discussion with Eugenia about a page. |
| `type: discussion`, `kind: question` | Saved question about a branch of the tree (`about`). |
| `type: discussion`, `kind: note` | Quick note: Eugenia answers it with candidate knowledge and references to look for. |
| `type: quiz` | Review session: the trace mastery is recomputed from. |

- A discussion appears on the page it is about, and is placed under it in the common hierarchy.
- A message with `kind: summary` sums up the discussion.
- A knowledge item extracted from a discussion refers to it by its `id` in `extracted_from`.
- A discussion is private by default; a quiz is never published.

### Quizzes

A quiz is about the category, the knowledge item or the reference being reviewed; `asks` lists its
flashcards. Each question starts a branch: the question, the answer of the user, then the feedback
on it, which carries the **score**, from 0 to 1.

```yaml
type: message
author: ai
kind: feedback                           # question | feedback
flashcard: 01M6BC89W0J04TZ0V9ZXT186H6
score: 0.3
self_assessed: true                      # the user gave the score (optional)
```

Only quizzes count for mastery.

### Mastery

Mastery is computed per flashcard; the mastery of a knowledge item or a category is the average
of its flashcards. For each flashcard, starting from its creation date (day `e` = `f`, m = 0.5,
β = 0.95), the quiz scores x are replayed in chronological order, on day d:

1. m ← m · β^(d − e) (decay);
2. m ← (1 − α) · m + α · x (α = 0.5);
3. if x > 0.5: β ← 1 − 0.05 / (1 + d − f); otherwise f ← d and β ← 0.95;
4. e ← d.

The current mastery is m · β^(today − e). The parameters are in the configuration; changing them
applies retroactively.

## Links

**Relative** Markdown links to the `index.md` of the target page:
`[Lilith](../lilith/index.md)`, including from one space to another (`../wiki/…` from a
discussion). The app rewrites them when a page is renamed, moved or deleted (the link then
becomes text). Deleting a reference turns its citations into plain descriptions (its title). On
publication, a link to something that is not published becomes text.

## Pages imported from another wiki

A page copied from the public wiki of someone else is a page like any other, which remembers where
it comes from:

```yaml
imported_from:
  repo: https://github.com/bob/eugenia-wiki-public
  path: wiki/sea/tides/index.md
  sha: a2d07f6     # fingerprint of the file of the source, when it was copied
  copy: 5c1e9b4    # fingerprint of the copy, which tells whether it was changed here
```

- It keeps its `id`: it is never imported twice, and the pages imported apart stay linked.
- The pages it contains and the references it cites come with it, and each has its own
  `imported_from`. The index of a reference follows the reference. Embeddings are not copied.
- Links to pages that are not in the wiki become text.
- A new version of the source replaces the text and the attributes, but not what the user decides:
  the place of the page, its `visibility`, its `order`, the `category` of a reference.
- An imported flashcard has no answers yet. Its mastery decreases from its own `created_at`, so an
  older one is to review at once.
- When the page is published, `imported_from` is too: everyone sees where it comes from.

## Configuration (`.notes/config.yml`)

```yaml
format: 3                           # version of the format
title: My wiki
root: wiki/                         # the wiki
library: library/                   # the library
discussions: discussions/           # the discussions
private_repo: alice/eugenia-wiki    # copied to the public repository (owner detection)
default_visibility: private
mastery:
  initial: 0.5
  alpha: 0.5
  decay_rate: 0.05
  success_threshold: 0.5            # success if score > 0.5
  reminder_threshold: 0.4           # review reminder below this threshold
```

Personal settings (token, API keys, AI provider) are never in the repository.

## Visibility

1. A new page is private.
2. Without `visibility`, a page inherits from its parent (the root: `default_visibility`).
3. A public page cannot have a private ancestor (`validate` and the publication refuse it).
4. Making a page public does not make its descendants public (the app offers to include them).
5. Making a page private makes all its descendants private.
6. Each library reference has its own visibility (private by default). A private reference is published
   as its bibliographic record only (title, kind, authors, date, URL), so that public knowledge
   can still cite it; its content, personal file, index and tags stay private. The category of a
   reference is only published if the category is public.

## Generated public repository

The public repository, written by the publication only, contains the public pages of the wiki
and the library (without personal files of references, nor links or references to anything
unpublished), the indexes of public references (`_index/`), the bibliographic records of private
references, the attached files of the public pages, the public descriptions renamed `_summary.md`,
the discussions marked public (never quizzes), a reduced configuration, a `README.md` and
`.notes/index.json`:

```json
{
  "format": "eugenia-index",
  "version": 5,
  "generated": "2026-11-17T16:28:24.202Z",
  "title": "Demo wiki",
  "files": [{ "path": "wiki/index.md", "sha": "a2d07f6…", "size": 540 }],
  "texts": { "wiki/index.md": "---\nid: 01M6B5CJM0EDQQYQ3XR5ZN1ACK\n…" }
}
```

`files` lists every published file, with its git blob SHA; `texts` holds the content of the
Markdown files and of the configuration. The app reads the whole wiki from this file, without the
GitHub API (raw.githubusercontent.com), then only the images and the documents on demand.

Until version 4, the index did not contain the texts, and the wiki was in format 2: the app still
reads these repositories, which it converts in memory, until they are published again.

## Converting a wiki of format 2

Format 2 is the one of Eugenia before MooD. Its owner converts it once, either way:

- in the app, which offers it when the wiki is opened ("Convert the wiki"): one commit;
- with the command line, in a clone of the private repository: `eugenia migrate` (`--dry-run` shows
  what it would do), then review the changes and commit them.

Pages, references, flashcards, discussions and quizzes are kept with their identifiers, and mastery
stays the same. What was derived is kept too, up to date if it was, except the embeddings of the
discussions, to compute again. What changes in the files:

| Format 2 | Format 3 |
|---|---|
| `type: source`, `kind: web`, `published` | `type: reference`, `kind: website`, `published_at` |
| `sources: [{ ref, locator }]` | `references` |
| `created`, `updated` | `created_at`, `modified_at` |
| a missing `id` or `type` | written in the file |
| pages at the root of the repository (`root: ""`) | in `wiki/` |
| discussion in one file, one section per message | a folder, each message in the one it answers |
| `scope_node` | `about` |
| `kind: quiz` | `type: quiz` |
| `## Knowledge to extract` in the pages of an index | `_knowledge.md` |
| section named `<source id>#<path>` | its own `id` |
| `sources` and `text_sha` in derived files | `made_from` |
| `_index/_embeddings.json`, `discussions/_embeddings/` | `_embedding.json` of each node |

An earlier version of Eugenia (the app, the command line, the publication action) cannot read a
converted wiki.
