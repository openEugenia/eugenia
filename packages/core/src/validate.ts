/** Validation of a wiki: what MooD says of its nodes, and the rules of Eugenia. */
import type { WikiView } from "./operations.ts";
import { publicSummaryProblems } from "./publish.ts";
import { joinPath } from "./text.ts";
import { isDiscussionPath, spaceOf } from "./tree.ts";
import { Quiz } from "./classes.ts";
import type { Problem } from "./types.ts";

export interface ValidationOptions {
  /** Check internal links (default: yes). */
  links?: boolean;
}

/** Those do not prevent a wiki from being read: something refers to a page deleted since, etc. */
const WARNINGS: ReadonlySet<string> = new Set(["unknown-node", "wrong-class", "broken-rule"]);

export function validateWiki(
  view: WikiView,
  configProblems: readonly string[] = [],
  options: ValidationOptions = {},
): Problem[] {
  const { tree, files, config, repository } = view;
  const problems: Problem[] = configProblems.map((message) => ({
    level: "error",
    code: "invalid-config",
    message,
    path: ".notes/config.yml",
  }));
  for (const { level, code, message, path, attribute } of repository.validate()) {
    // The repository may have other files, that Eugenia does not read.
    if (!spaceOf(config, path) && !path.startsWith(`${config.discussions}/`)) continue;
    if (code === "broken-link" && options.links === false) continue;
    const node = repository.at(path);
    problems.push({
      level: WARNINGS.has(code) ? "warning" : level,
      code,
      message: `"${node?.title || path}": ${attribute ? `${attribute}: ` : ""}${message}`,
      path,
      ...(node?.id ? { nodeId: node.id } : {}),
    });
  }
  problems.push(...tree.problems);

  for (const node of tree.nodes.values()) {
    if (node.file && !files.has(joinPath(node.path, node.file)))
      problems.push({
        level: "warning",
        code: "missing-source-file",
        message: `The reference "${node.title}" refers to the personal file "${node.file}", which cannot be found.`,
        path: node.indexPath,
        nodeId: node.id,
      });
    const summary = node.isPublic && node.summaries.public;
    if (summary)
      problems.push(...publicSummaryProblems(tree, node, repository.read(summary.path) ?? ""));
  }

  for (const file of files.values()) {
    const isStray = file.path.startsWith(`${config.discussions}/`) && file.path.endsWith(".md");
    if (isStray && file.path.split("/").length === config.discussions.split("/").length + 1)
      problems.push({
        level: "warning",
        code: "stray-file",
        message: `"${file.path}" is not read: a discussion is a folder with an index.md.`,
        path: file.path,
      });
  }
  for (const quiz of repository.find(Quiz)) {
    const path = joinPath(quiz.path, "index.md");
    if (quiz.visibility !== "public" || !isDiscussionPath(config, path)) continue;
    problems.push({
      level: "warning",
      code: "public-quiz",
      message: `The quiz "${quiz.title}" is marked public: it will not be published, quizzes never are.`,
      path,
    });
  }
  return problems;
}

export function hasErrors(problems: readonly Problem[]): boolean {
  return problems.some((p) => p.level === "error");
}
