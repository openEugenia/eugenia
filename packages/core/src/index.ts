/**
 * @openeugenia/core — the data model of Eugenia, on top of MooD, without anything specific to a
 * browser or to Node.js: the classes of a wiki, its pages, its publication and mastery.
 */
export * from "./types.ts";
export * from "./text.ts";
export * from "./frontmatter.ts";
export * from "./config.ts";
export * from "./classes.ts";
export * from "./repository.ts";
export * from "./tree.ts";
export * from "./links.ts";
export * from "./bodies.ts";
export * from "./pages.ts";
export * from "./discussion.ts";
export * from "./summaries.ts";
export * from "./hierarchy.ts";
export * from "./source-index.ts";
export * from "./extraction.ts";
export * from "./embeddings.ts";
export * from "./mastery.ts";
export * from "./visibility.ts";
export * from "./operations.ts";
export * from "./imports.ts";
export * from "./wiki.ts";
export * from "./wiki-index.ts";
export * from "./publish.ts";
export * from "./validate.ts";
export * from "./init.ts";
export { migrateWiki, needsMigration, type Migration } from "./migration/index.ts";
