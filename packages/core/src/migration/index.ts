/**
 * Converts a wiki from format 2, the one of Eugenia before MooD, to the current format, where it is
 * a MooD repository. Nothing is asked to a model, and nothing written by the user is lost: what is
 * derived from the pages (descriptions, indexes, embeddings) is kept too, up to date if it was.
 *
 * The result only depends on the files: converting the same wiki on two devices gives the same
 * identifiers.
 */
import { MarkdownDocument, memoryStore, Repository, type Node } from "@openeugenia/mood";
import {
  basename,
  dirname,
  gitBlobSha,
  internalLinks,
  isReservedName,
  isUnder,
  joinPath,
  rewriteLinksForMove,
  shortSha,
  timestamp,
  ulid,
} from "@openeugenia/mood/text";
import { Citation, classes, type Message } from "../classes.ts";
import { CONFIG_PATH, FORMAT, parseConfig, serializeConfig } from "../config.ts";
import { PROPOSALS_FILE } from "../source-index.ts";
import type { FileChange, RepoFile } from "../types.ts";
import {
  embeddedSectionSha,
  embeddedSha,
  indexedSha,
  isSummaryCurrent,
  number,
  readDiscussions,
  readPages,
  readVectors,
  splitIndexBody,
  summaryFile,
  text,
  texts,
  type Attributes,
  type Audience,
  type OldDiscussion,
  type OldMessage,
  type OldVector,
  type Page,
} from "./format-2.ts";

export interface MigrationInput {
  files: Iterable<RepoFile>;
  readText(path: string): Promise<string>;
}

export interface Migration {
  /** False if the wiki is already in the current format, or if there is no wiki. */
  needed: boolean;
  changes: FileChange[];
  /** What the user may want to check, one sentence each. */
  notes: string[];
}

/** True for a wiki that this version cannot read before it is converted. */
export function needsMigration(config: string | undefined, paths: Iterable<string>): boolean {
  if (parseConfig(config).config.format >= FORMAT) return false;
  const { root, library } = parseConfig(config).config;
  for (const path of paths)
    if (basename(path) === "index.md" && (isUnder(root, path) || isUnder(library, path)))
      return true;
  return config !== undefined;
}

export async function migrateWiki(input: MigrationInput): Promise<Migration> {
  const files = new Map([...input.files].map((file) => [file.path, file]));
  const configText = files.has(CONFIG_PATH) ? await input.readText(CONFIG_PATH) : undefined;
  if (!needsMigration(configText, files.keys())) return { needed: false, changes: [], notes: [] };
  return new Converter(files, input.readText, configText).run();
}

/** A description, an index or an embedding, to write once every node is at its place. */
type Derived = (repository: Repository, clock: Clock) => Promise<void>;
interface Clock {
  date: Date;
  vector: OldVector | null;
}

class Converter {
  readonly #files: ReadonlyMap<string, RepoFile>;
  readonly #read: (path: string) => Promise<string>;
  readonly #config;
  /** New files, by path. */
  readonly #written = new Map<string, string>();
  /** Files that have a new place, or none: old path → new path. */
  readonly #moved = new Map<string, string | null>();
  readonly #derived: Derived[] = [];
  /** Identifiers of the sections, which were a path in the index of their source. */
  readonly #sections = new Map<string, string>();
  readonly #notes: string[] = [];
  #pages: Page[] = [];

  constructor(
    files: ReadonlyMap<string, RepoFile>,
    read: (path: string) => Promise<string>,
    configText: string | undefined,
  ) {
    this.#files = files;
    this.#read = read;
    this.#config = parseConfig(configText).config;
  }

  async run(): Promise<Migration> {
    const { root, discussions } = this.#config;
    this.#pages = await readPages(this.#config, this.#files, this.#read);
    const conversations = await readDiscussions(discussions, this.#files, this.#read);
    for (const page of this.#pages) page.id ||= await idFor(page.dir, page.data.created);
    for (const page of this.#pages) if (page.type === "source") await this.#sectionsOf(page);
    if (root === "") this.#moveRoot();
    const names = await this.#place(conversations);

    for (const page of this.#pages) await this.#page(page);
    for (const discussion of conversations) this.#discussion(discussion, names.get(discussion)!);
    this.#rewriteOthers(await this.#others());
    const { folder_name_max_length: _, ...extra } = this.#config.extra;
    this.#written.set(
      CONFIG_PATH,
      serializeConfig({ ...this.#config, root: root || "wiki", extra }),
    );
    await this.#derive();
    return { needed: true, changes: await this.#changes(), notes: this.#notes };
  }

  // -------------------------------------------------------------------------
  // Places and identifiers
  // -------------------------------------------------------------------------

  /** Pages at the root of the repository go to `wiki/`: a node cannot hold the library. */
  #moveRoot(): void {
    const others = [this.#config.library, this.#config.discussions];
    const own = this.#pages.filter((page) => page.space === "wiki");
    if (own.some((page) => page.dir === "wiki"))
      throw new Error("The pages move to “wiki/”, but a page is already there: rename it first.");
    const top = new Set(own.map((page) => page.dir.split("/")[0]!));
    // The images of the first page go with it, not the other files of the repository.
    const first = own.find((page) => page.dir === "");
    const shown = new Set(internalLinks(first?.body ?? "", "index.md").map((link) => link.path));
    for (const path of this.#files.keys()) {
      if (others.some((dir) => isUnder(dir, path))) continue;
      const [name, ...rest] = path.split("/");
      const isOwn =
        rest.length > 0
          ? top.has(name!)
          : /^(index\.md|_)/.test(name!) || (shown.has(name!) && !name!.endsWith(".md"));
      if (isOwn) this.#moved.set(path, joinPath("wiki", path));
    }
  }

  #newDir(dir: string): string {
    if (this.#config.root !== "") return dir;
    const { library, discussions } = this.#config;
    return isUnder(library, dir) || isUnder(discussions, dir) ? dir : joinPath("wiki", dir);
  }

  /** New place of a file or a folder that a link leads to. */
  readonly #map = (path: string): string | undefined => {
    const file = this.#moved.get(path) ?? this.#moved.get(joinPath(path, "index.md"));
    if (file) return this.#moved.has(path) ? file : dirname(file);
    const dir = this.#newDir(path);
    return dir !== path && this.#pages.some((p) => p.dir === path) ? dir : undefined;
  };

  async #sectionsOf(source: Page): Promise<void> {
    const index = joinPath(source.dir, "_index");
    for (const path of this.#files.keys()) {
      if (!isUnder(index, path) || basename(path) !== "index.md") continue;
      const key = dirname(path).slice(index.length + 1);
      if (key === "" || key.split("/").some(isReservedName)) continue;
      const id = `${source.id}#${key}`;
      this.#sections.set(id, await idFor(id, source.data.updated));
    }
  }

  /** The folder of each discussion, and of each message in it. */
  async #place(discussions: readonly OldDiscussion[]): Promise<Map<OldDiscussion, Placed>> {
    const out = new Map<OldDiscussion, Placed>();
    const taken = new Set<string>();
    for (const discussion of discussions) {
      let { name } = discussion;
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${discussion.name}-${i}`;
      taken.add(name.toLowerCase());
      const dir = joinPath(this.#config.discussions, name);
      this.#moved.set(discussion.path, joinPath(dir, "index.md"));
      const id =
        text(discussion.data.id) ?? (await idFor(discussion.path, discussion.data.created));
      const isQuiz = discussion.data.kind === "quiz";
      const messages: PlacedMessage[] = [];
      const counts = new Map<string, number>();
      let last = 0;
      for (const [i, message] of discussion.messages.entries()) {
        const answered = message.file
          ? messages.find((m) => m.id === message.parent)
          : // Each question of a quiz starts a branch, with the answer and the feedback below it.
            isQuiz && message.meta.role !== "feedback" && message.author === "ai"
            ? undefined
            : messages.at(-1);
        const parent = answered?.dir ?? dir;
        const number = (counts.get(parent) ?? 0) + 1;
        counts.set(parent, number);
        // Identifiers follow the order of the messages, even within one second.
        last = Math.max(Date.parse(message.at ?? "") || 0, last + 1);
        const own = joinPath(parent, String(number));
        messages.push({ message, id: message.id ?? (await idFor(`${id}/${i}`, last)), dir: own });
        if (message.file) this.#moved.set(message.file, joinPath(own, "index.md"));
      }
      out.set(discussion, { id, dir, messages });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Pages
  // -------------------------------------------------------------------------

  /** The text of a file, with links that lead to the same nodes from its new place. */
  #links(body: string, from: string, to: string): string {
    return rewriteLinksForMove(body, from, to, this.#map);
  }

  #write(path: string, attributes: Record<string, unknown>, body: string): void {
    const known = Object.entries(attributes).filter(([, value]) => value !== undefined);
    this.#written.set(path, MarkdownDocument.create(Object.fromEntries(known), body).toString());
  }

  #date(value: unknown, where: string): string | undefined {
    const written = text(value);
    if (written === undefined) return undefined;
    const time = Date.parse(written);
    if (!Number.isNaN(time)) return timestamp(new Date(time));
    this.#notes.push(`The date “${written}” of “${where}” cannot be read: it is left out.`);
    return undefined;
  }

  #id = (id: unknown): string | undefined => {
    const written = text(id);
    return written && (this.#sections.get(written) ?? written);
  };

  async #page(page: Page): Promise<void> {
    const { data, type } = page;
    const from = joinPath(page.dir, "index.md");
    const to = joinPath(this.#newDir(page.dir), "index.md");
    if (page.error) {
      this.#notes.push(`“${from}” is left as it is: ${page.error}`);
      if (this.#files.has(from)) return;
    }
    const isTop = page.parent === null;
    // What a page takes from its parent is written where the parent cannot give it any more.
    const inherits = data.visibility === undefined;
    const written =
      inherits && !(type === "source" || (isTop && page.visibility === "public"))
        ? undefined
        : page.visibility;
    const { id: _id, type: declared, title: _title, visibility: _visibility, ...rest } = data;
    const {
      created,
      updated,
      tags,
      order,
      kind,
      authors,
      published,
      url,
      file,
      category,
      extracted_from,
      sources,
      ...unknown
    } = rest;
    if (declared !== undefined && !KNOWN_TYPES.has(String(declared)))
      this.#notes.push(`“${page.title}” had the unknown type “${declared}”: it is a ${type}.`);
    this.#write(
      to,
      {
        id: page.id,
        type: type === "source" ? "reference" : type,
        title: text(data.title) ?? (isTop ? page.title : undefined),
        kind: kind === "web" ? "website" : kind,
        authors: list(authors),
        published_at: text(published),
        url: this.#url(url, page.title),
        file: await this.#file(page, text(file)),
        category,
        visibility: written,
        tags: list(tags),
        order: number(order),
        extracted_from: this.#id(extracted_from),
        references: citations(sources),
        ...unknown,
        created_at: this.#date(created, page.title),
        modified_at: this.#date(updated, page.title),
      },
      this.#links(page.body, from, to),
    );
    for (const audience of ["private", "public"] as const) await this.#summary(page, audience);
    await this.#embedding(page);
    if (type === "source") await this.#index(page);
  }

  #url(value: unknown, title: string): string | undefined {
    const url = text(value);
    if (url === undefined || URL.canParse(url)) return url;
    if (URL.canParse(`https://${url}`) && /^[^\s/]+\.[^\s/]+/.test(url)) return `https://${url}`;
    this.#notes.push(`The address of “${title}” is not valid: “${url}”.`);
    return url;
  }

  /** The attached file of a source is beside its `index.md`. */
  async #file(page: Page, file: string | undefined): Promise<string | undefined> {
    if (!file?.includes("/")) return file;
    const from = joinPath(page.dir, file);
    const to = joinPath(page.dir, basename(file));
    if (!this.#files.has(from) || this.#files.has(to)) {
      this.#notes.push(`The file “${file}” of “${page.title}” must be beside its “index.md”.`);
      return file;
    }
    this.#moved.set(from, to);
    return basename(file);
  }

  // -------------------------------------------------------------------------
  // What is derived from the pages
  // -------------------------------------------------------------------------

  async #summary(page: Page, audience: Audience): Promise<void> {
    const from = summaryFile(page.dir, audience);
    if (!this.#files.has(from)) return;
    const dir = this.#newDir(page.dir);
    const to = summaryFile(dir, audience);
    const { data, content, error } = MarkdownDocument.parse(await this.#read(from));
    if (error) {
      this.#notes.push(`“${from}” is left as it is: ${error}`);
      this.#moved.set(from, to);
      return;
    }
    const {
      id: _id,
      type: _type,
      scope: _scope,
      model,
      generated,
      locked,
      sources,
      ...unknown
    } = data;
    const body = this.#links(content, from, to);
    const attributes = {
      ...unknown,
      type: "summary",
      model: text(model),
      generated_at: this.#date(generated, from),
      locked: locked === true || undefined,
    };
    // Its earlier origin does not match what the description is compared with now: it is stale.
    this.#write(to, { ...attributes, made_from: fingerprints(sources) }, body);
    if (!isSummaryCurrent(page, audience, sources, this.#files)) return;
    this.#derived.push(async (repository) => {
      const node = repository.at(dir)!;
      await node.write_description(body, { audience });
      const made_from = MarkdownDocument.parse(repository.read(to)!).data.made_from;
      this.#write(to, { ...attributes, made_from }, body);
      repository.write(to, this.#written.get(to)!);
    });
  }

  async #embedding(page: Page): Promise<void> {
    const from = joinPath(page.dir, "_embedding.json");
    if (!this.#files.has(from)) return;
    this.#moved.set(from, null);
    const stored = readVectors(await this.#read(from)).get("");
    if (stored)
      this.#vector(this.#newDir(page.dir), stored, (await embeddedSha(page)) === stored.sha);
  }

  /** Keeps a vector that was computed already. */
  #vector(dir: string, stored: OldVector, isCurrent: boolean): void {
    this.#derived.push(async (repository, clock) => {
      const node = repository.at(dir);
      if (!node) return;
      clock.date = new Date(Date.parse(stored.generated ?? "") || 0);
      clock.vector = stored;
      await repository.embed({ scope: { tree: () => [node] } });
      const path = joinPath(dir, "_embedding.json");
      const file = repository.read(path);
      if (file === undefined) return; // nothing is searched by meaning in this node any more
      const data = JSON.parse(file) as Record<string, unknown>;
      if (!isCurrent) data.made_from = { [node.id]: stored.sha };
      this.#written.set(path, `${JSON.stringify(data, null, 2)}\n`);
    });
  }

  async #index(source: Page): Promise<void> {
    const folder = joinPath(source.dir, "_index");
    const root = joinPath(folder, "index.md");
    if (!this.#files.has(root)) return;
    const { data, content } = MarkdownDocument.parse(await this.#read(root));
    const { description, proposals } = splitIndexBody(content);
    const model = text(data.model);
    const generated_at = this.#date(data.generated, root);
    const isCurrent = text(data.text_sha) === (await indexedSha(source));
    const summary = description || text(data.title) || source.title;
    const attributes = { type: "summary", model, generated_at };
    this.#write(root, { ...attributes, made_from: { [source.id]: text(data.text_sha) } }, summary);
    if (isCurrent)
      this.#derived.push(async () => {
        const made_from = await indexFingerprint(source, this.#written);
        this.#write(root, { ...attributes, made_from }, summary);
      });
    await this.#proposals(source.dir, source.id, proposals, summary, { model, generated_at });

    const vectorsFile = joinPath(folder, "_embeddings.json");
    const vectors = this.#files.has(vectorsFile)
      ? readVectors(await this.#read(vectorsFile))
      : new Map<string, OldVector>();
    this.#moved.set(vectorsFile, null);
    const titles = new Map<string, string>();
    const keys = [...this.#sections.keys()]
      .filter((id) => id.startsWith(`${source.id}#`))
      .map((id) => id.slice(source.id.length + 1))
      .sort((a, b) => a.split("/").length - b.split("/").length);
    for (const key of keys) {
      const dir = joinPath(folder, key);
      const path = joinPath(dir, "index.md");
      const { data, content } = MarkdownDocument.parse(await this.#read(path));
      const { type: _type, title, order, ...unknown } = data;
      const { description, proposals, statements } = splitIndexBody(content);
      const id = this.#sections.get(`${source.id}#${key}`)!;
      const place = number(order);
      titles.set(key, text(title) ?? basename(key));
      this.#write(
        path,
        {
          id,
          type: "section",
          title: text(title),
          order: place !== undefined && Number.isInteger(place) && place > 0 ? place : undefined,
          ...unknown,
          created_at: generated_at,
          modified_at: generated_at,
        },
        description,
      );
      await this.#proposals(dir, id, proposals, description, { model, generated_at });
      const vector = vectors.get(key);
      if (!vector) continue;
      const parts = key.split("/");
      const above = parts.flatMap((_, i) => titles.get(parts.slice(0, i + 1).join("/")) ?? []);
      const sha = await embeddedSectionSha([source.title, ...above], description, statements);
      this.#vector(dir, vector, sha === vector.sha);
    }
  }

  /** Knowledge to extract, which was in the text of the index, has its own file. */
  async #proposals(
    dir: string,
    id: string,
    proposals: string,
    about: string,
    origin: { model: string | undefined; generated_at: string | undefined },
  ): Promise<void> {
    if (proposals === "") return;
    const made_from = { [id]: shortSha(await gitBlobSha(about)) };
    this.#write(
      joinPath(dir, PROPOSALS_FILE),
      { type: "knowledge-proposals", ...origin, made_from },
      proposals,
    );
  }

  // -------------------------------------------------------------------------
  // Discussions
  // -------------------------------------------------------------------------

  #discussion(discussion: OldDiscussion, { id, dir, messages }: Placed): void {
    const { data, path } = discussion;
    if (discussion.error) this.#notes.push(`“${path}” had no readable fields: ${discussion.error}`);
    const {
      id: _id,
      type: _type,
      kind,
      title,
      about,
      scope_node,
      visibility,
      created,
      updated,
      ...unknown
    } = data;
    const nodes = [about, scope_node].map(this.#id);
    const [subject, scope] = nodes.filter((n) => n !== undefined && this.#exists(n));
    const name = text(title);
    const file = joinPath(dir, "index.md");
    const isQuiz = kind === "quiz";
    const cards = messages.flatMap(({ message }) => text(message.meta.card) ?? []);
    const asks = [...new Set(cards)].filter((card) => this.#exists(card));
    this.#write(
      file,
      {
        id,
        type: isQuiz ? "quiz" : "discussion",
        ...(kind === "question" || kind === "note" ? { kind } : {}),
        title: name,
        about: subject ?? this.#pages.find((p) => p.parent === null && p.space === "wiki")!.id,
        ...(scope !== undefined && scope !== subject ? { scope } : {}),
        ...(isQuiz && asks.length > 0 ? { asks } : {}),
        visibility: visibility === "public" ? "public" : "private",
        ...unknown,
        created_at: this.#date(created, path),
        modified_at: this.#date(updated ?? created, path),
      },
      "",
    );
    for (const { message, id, dir } of messages) this.#message(discussion, message, id, dir);
  }

  #exists(id: string): boolean {
    return this.#pages.some((page) => page.id === id) || [...this.#sections.values()].includes(id);
  }

  #message(discussion: OldDiscussion, message: OldMessage, id: string, dir: string): void {
    const file = joinPath(dir, "index.md");
    const {
      id: _id,
      parent: _parent,
      role,
      card,
      score,
      self,
      based_on,
      ...unknown
    } = message.meta;
    const points = number(score);
    const attributes: Partial<Message["attributes"]> & Record<string, unknown> = {
      id,
      type: "message",
      author: message.author,
      ...(role === "question" || role === "feedback" || role === "summary"
        ? { kind: role }
        : { role }),
      flashcard: text(card),
      score: points === undefined ? undefined : Math.min(1, Math.max(0, points)),
      self_assessed: self === true || undefined,
      based_on: Array.isArray(based_on) ? based_on.flatMap((n) => this.#id(n) ?? []) : undefined,
      ...unknown,
    };
    const at = this.#date(message.at, discussion.path);
    this.#write(
      file,
      { ...attributes, created_at: at, modified_at: at },
      this.#links(message.body, message.file ?? discussion.path, file),
    );
  }

  // -------------------------------------------------------------------------
  // Everything else
  // -------------------------------------------------------------------------

  /** Markdown files that are not pages, such as the README: only their links change. */
  async #others(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const path of this.#files.keys()) {
      if (!path.endsWith(".md") || path.split("/").some(isReservedName)) continue;
      if (this.#written.has(this.#moved.get(path) ?? path)) continue;
      out.set(path, await this.#read(path));
    }
    return out;
  }

  #rewriteOthers(others: ReadonlyMap<string, string>): void {
    for (const [path, content] of others) {
      const to = this.#moved.get(path) ?? path;
      const next = this.#links(content, path, to);
      if (next !== content) this.#written.set(to, next);
    }
  }

  /** Keeps what is derived from the nodes up to date, now that they are written another way. */
  async #derive(): Promise<void> {
    if (this.#derived.length === 0) return;
    const clock: Clock = { date: new Date(0), vector: null };
    const repository = await Repository.open(memoryStore(Object.fromEntries(this.#written)), {
      classes,
      now: () => clock.date,
      embedder: {
        get model() {
          return clock.vector?.model ?? "";
        },
        embed: async () => [clock.vector!.vector],
      },
    });
    for (const derive of this.#derived) await derive(repository, clock);
  }

  async #changes(): Promise<FileChange[]> {
    const changes: FileChange[] = [];
    for (const [path, content] of this.#written) {
      const before = this.#files.get(path);
      if (before && before.sha === (await gitBlobSha(content))) continue;
      changes.push({ op: "write", path, content });
    }
    for (const [from, to] of this.#moved) {
      const file = this.#files.get(from);
      if (!file || from === to) continue;
      if (to !== null && !this.#written.has(to))
        changes.push({ op: "copy", path: to, from, sha: file.sha });
      if (!this.#written.has(from)) changes.push({ op: "delete", path: from });
    }
    // Embeddings of the discussions: each message will have its own.
    const old = joinPath(this.#config.discussions, "_embeddings");
    for (const path of this.#files.keys())
      if (isUnder(old, path)) changes.push({ op: "delete", path });
    return changes;
  }
}

interface PlacedMessage {
  message: OldMessage;
  id: string;
  dir: string;
}
interface Placed {
  id: string;
  dir: string;
  messages: PlacedMessage[];
}

const KNOWN_TYPES = new Set(["category", "knowledge", "flashcard", "source", "note"]);

const list = (value: unknown): string[] | undefined => {
  const items = texts(value);
  return items.length > 0 ? items : undefined;
};

/** `sources` → `references`: the identifier alone when there is nothing more to say. */
function citations(value: unknown): Citation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.flatMap((item): Citation[] => {
    if (typeof item === "string")
      return [/^https?:\/\//.test(item) ? { url: item } : { description: item }];
    if (!item || typeof item !== "object") return [];
    const { ref, locator, description, url } = item as Attributes;
    const citation = {
      reference: text(ref),
      locator: text(locator),
      description: text(description),
      url: text(url),
    };
    const known = Object.entries(citation).filter(([, v]) => v !== undefined);
    if (known.length === 0 || (known.length === 1 && citation.locator)) return [];
    return [
      known.length === 1 && citation.reference ? citation.reference : Object.fromEntries(known),
    ];
  });
  return out.length > 0 ? out : undefined;
}

function fingerprints(sources: unknown): Record<string, string> {
  if (!sources || typeof sources !== "object") return {};
  return Object.fromEntries(Object.entries(sources).map(([id, sha]) => [id, String(sha)]));
}

/** What MooD compares the index of a reference with, asked on a copy of the reference alone. */
async function indexFingerprint(
  source: Page,
  written: ReadonlyMap<string, string>,
): Promise<unknown> {
  const file = joinPath(source.dir, "index.md");
  const repository = await Repository.open(memoryStore({ [file]: written.get(file)! }), {
    classes,
  });
  const reference = repository.at(source.dir) as Node & {
    write_tree_index(outline: object): Promise<unknown>;
  };
  await reference.write_tree_index({ title: source.title, description: "-", children: [] });
  const index = repository.read(joinPath(source.dir, "_index", "index.md"))!;
  return MarkdownDocument.parse(index).data.made_from;
}

/** An identifier that only depends on what it is for, and on when it was made. */
async function idFor(name: string, at: unknown): Promise<string> {
  const time = typeof at === "number" ? at : Date.parse(text(at) ?? "") || 0;
  const sha = await gitBlobSha(name);
  const random = Uint8Array.from({ length: 16 }, (_, i) =>
    parseInt(sha.slice(i * 2, i * 2 + 2), 16),
  );
  return ulid(time, random);
}
