/** Dependency-free constants (usable without loading the SDKs). */

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const DEFAULT_OLLAMA_URL = "http://localhost:11434/v1";
export const DEFAULT_OLLAMA_MODEL = "llama3.1";
export const DEFAULT_OPENAI_URL = "https://api.openai.com/v1";
export const DEFAULT_MISTRAL_URL = "https://api.mistral.ai/v1";
/** Default embedding model (semantic search), from Mistral. */
export const DEFAULT_EMBEDDING_MODEL = "mistral-embed";
/** Default model of Eugenia's conversations and tasks with a Mistral key. */
export const DEFAULT_MISTRAL_CHAT_MODEL = "mistral-medium-latest";
/** Default transcription model of recordings, from Mistral (Voxtral). */
export const DEFAULT_TRANSCRIPTION_MODEL = "voxtral-mini-latest";

/** A model offered in the settings. */
export interface ModelOption {
  model: string;
  label: string;
  /** Trade-off, for the settings. */
  description?: string;
}

/** Models of Eugenia's conversations and tasks offered with a Mistral key. */
export const MISTRAL_CHAT_MODELS: readonly ModelOption[] = [
  {
    model: "mistral-medium-latest",
    label: "Mistral Medium",
    description: "balanced: quality and speed",
  },
  { model: "mistral-large-latest", label: "Mistral Large", description: "the most capable" },
  { model: "mistral-small-latest", label: "Mistral Small", description: "fast and cheap" },
];

/** Models of Eugenia's conversations and tasks offered with a Claude key. */
export const CLAUDE_MODELS: readonly ModelOption[] = [
  { model: "claude-opus-5-5", label: "Claude Opus 5.5", description: "the most capable" },
  { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", description: "balanced" },
  { model: "claude-haiku-5-5", label: "Claude Haiku 5.5", description: "fast and cheap" },
  { model: "claude-fable-5-2", label: "Claude Fable 5.2" },
];

/** Models of the search by meaning offered with a Mistral key. */
export const MISTRAL_EMBEDDING_MODELS: readonly ModelOption[] = [
  { model: "mistral-embed", label: "Mistral Embed" },
];

/** Models of the transcription of recordings offered with a Mistral key. */
export const MISTRAL_TRANSCRIPTION_MODELS: readonly ModelOption[] = [
  { model: "voxtral-mini-latest", label: "Voxtral Mini Transcribe" },
];
/** Model of indexing presets, with or without reasoning (OpenAI-compatible Mistral API). */
export interface IndexModelPreset {
  id: string;
  label: string;
  model: string;
  /** `reasoning_effort` sent to the model (absent: the model does not support it). */
  reasoningEffort?: "none" | "low" | "medium" | "high";
  /** Trade-off, for the settings. */
  description: string;
}

/**
 * Models offered to index the references (§8.6), from the slowest to the fastest. A model that
 * reasons thinks before writing the tree. Lengths and timings measured on a 30 KB text (2026-11).
 */
export const INDEX_MODEL_PRESETS: readonly IndexModelPreset[] = [
  {
    id: "large",
    label: "Mistral Large — with reasoning",
    model: "mistral-large-latest",
    reasoningEffort: "high",
    description:
      "The most detailed descriptions (about 130 words per node); about 5 minutes for a 30 KB text.",
  },
  {
    id: "small-reasoning",
    label: "Mistral Small — with reasoning",
    model: "mistral-small-latest",
    reasoningEffort: "high",
    description: "Fine-grained trees (about 60 words per node); about 40 s for a 30 KB text.",
  },
  {
    id: "small",
    label: "Mistral Small — without reasoning",
    model: "mistral-small-latest",
    reasoningEffort: "none",
    description: "Fast and cheap (about 50 words per node); about 25 s for a 30 KB text.",
  },
  {
    id: "ministral-14b",
    label: "Ministral 14B",
    model: "ministral-14b-latest",
    description: "Without reasoning (about 70 words per node); about 45 s for a 30 KB text.",
  },
  {
    id: "ministral-8b",
    label: "Ministral 8B",
    model: "ministral-8b-latest",
    description: "The cheapest (about 60 words per node); about 35 s for a 30 KB text.",
  },
];

/** Default indexing preset. */
export const DEFAULT_INDEX_PRESET = "small";

/** Default model for indexing references (the model of the default preset). */
export const DEFAULT_INDEX_MODEL = "mistral-small-latest";

export function indexPreset(id: string | undefined): IndexModelPreset | undefined {
  return INDEX_MODEL_PRESETS.find((p) => p.id === id);
}

/** Internal link produced by Eugenia: `[Title](eugenia:ID)`. */
export const EUGENIA_LINK_PREFIX = "eugenia:";
