/**
 * The providers of models are those of MooD. Eugenia adds the models that it uses when the user does
 * not choose one.
 */
import * as mood from "@openeugenia/mood/providers";
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_OLLAMA_MODEL } from "./constants.ts";

export {
  aiOf,
  embedderOf,
  isAbortError,
  isLocalUrl,
  ProviderError as AIError,
  selectProvider,
  type ChatMessage,
  type Effort,
  type GenerateRequest,
  type JsonRequest,
  type ModelProvider as AIProvider,
  type ProviderErrorKind as AIErrorKind,
  type ProviderInfo,
  type ProviderKind,
  type ProviderSelection,
  type ReasoningEffort,
  type SelectedProvider,
  type TranscribeOptions,
} from "@openeugenia/mood/providers";

/** Configuration of a provider, as entered in the settings. */
export type ProviderConfig = Omit<mood.ProviderConfig, "model"> & { model?: string };

const DEFAULT_MODELS: Readonly<Record<mood.ProviderKind, string>> = {
  anthropic: DEFAULT_ANTHROPIC_MODEL,
  ollama: DEFAULT_OLLAMA_MODEL,
  openai: "",
};

export function createProvider(
  config: ProviderConfig,
  options: { fetch?: typeof fetch } = {},
): mood.ModelProvider {
  return mood.createProvider(
    { ...config, model: config.model || DEFAULT_MODELS[config.kind] },
    options,
  );
}
