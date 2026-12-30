import type { PromptName, PromptOverrides, PromptVariables } from "../prompts/index.ts";
import { renderPrompt } from "../prompts/index.ts";
import type { AIProvider } from "../providers.ts";

/** Common context of Eugenia's tasks. */
export interface TaskContext {
  provider: AIProvider;
  prompts?: PromptOverrides;
  variables?: PromptVariables;
  signal?: AbortSignal;
}

export function systemPrompt(context: TaskContext, name: PromptName): string {
  return renderPrompt(name, context.prompts, context.variables);
}

export function withSignal<T extends object>(
  context: TaskContext,
  request: T,
): T & { signal?: AbortSignal } {
  return context.signal ? { ...request, signal: context.signal } : request;
}

/** Truncates content that is too long for a task that only needs a glimpse of it. */
export function excerpt(text: string, max: number): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}\n[…]`;
}
