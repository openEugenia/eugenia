/**
 * Personal settings, kept in the browser only (§5.9, §7, §11.1). The AI is set up with one key
 * per provider, given once (`keys`); each use — Eugenia's conversations and tasks, the local AI
 * for private content, the indexing of references, the search by meaning, the transcription of
 * recordings — then takes a model of a provider whose key is given (`models`), or by default the
 * best one available: a Mistral key alone is enough for everything.
 */
import type { ProviderConfig, ReasoningEffort } from "@openeugenia/ai";
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_INDEX_PRESET,
  DEFAULT_MISTRAL_CHAT_MODEL,
  DEFAULT_MISTRAL_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  DEFAULT_TRANSCRIPTION_MODEL,
  indexPreset,
} from "@openeugenia/ai/constants";
import { getSettingsRecord, putSettingsRecord } from "./db.ts";

export type Theme = "auto" | "light" | "dark";

/** The providers a key is given for. */
export type KeyProvider = "mistral" | "anthropic" | "openai" | "ollama";

/** The keys of the providers, each given once. */
export interface AIKeys {
  /** Mistral: conversations, indexing, search by meaning, transcription. */
  mistral?: string;
  /** Claude (Anthropic): conversations. */
  anthropic?: string;
  /** Another OpenAI-compatible server. */
  openai?: { baseUrl: string; apiKey?: string };
  /** A local server (Ollama…): its address. */
  ollama?: { baseUrl: string };
}

/** A model of a provider whose key is given. */
export interface ModelChoice {
  provider: KeyProvider;
  model: string;
  reasoningEffort?: ReasoningEffort;
}

/** The uses of the AI, each with its model. */
export type ModelUse = "chat" | "local" | "indexing" | "embeddings" | "transcription";

export interface AISettings {
  keys: AIKeys;
  /** The model chosen for each use; absent: the default of the keys given (see `modelFor`). */
  models: Partial<Record<ModelUse, ModelChoice>>;
  /** Preset of the indexing model (Mistral Small without reasoning by default), or `custom`. */
  indexingPreset?: string;
  /** Index each new or changed reference automatically (default: yes). */
  autoIndex?: boolean;
  /**
   * Re-evaluate the stale sub-wiki descriptions in the background, without asking node by node
   * (default: yes).
   */
  autoSummarize?: boolean;
  /** Keep private nodes for the local AI; `null`: question not asked yet. */
  localOnlyForPrivate: boolean | null;
  /** The "private content to a remote provider" warning was acknowledged. */
  remoteWarningAcknowledged: boolean;
}

export interface Settings {
  /** Fine-grained GitHub token (read/write limited to the private repository). */
  githubToken?: string;
  ai: AISettings;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = {
  ai: { keys: {}, models: {}, localOnlyForPrivate: null, remoteWarningAcknowledged: false },
  theme: "auto",
};

export const PROVIDER_LABELS: Record<KeyProvider, string> = {
  mistral: "Mistral",
  anthropic: "Claude",
  openai: "OpenAI-compatible server",
  ollama: "Local server",
};

/** The providers whose key (or address) is given. */
export function keyedProviders(keys: AIKeys): KeyProvider[] {
  return (["mistral", "anthropic", "openai", "ollama"] as const).filter((p) =>
    p === "openai" ? Boolean(keys.openai?.baseUrl) : Boolean(keys[p]),
  );
}

function isMistralUrl(url: string | undefined): boolean {
  return (url || DEFAULT_MISTRAL_URL).replace(/\/+$/, "") === DEFAULT_MISTRAL_URL;
}

function isLocal(config: ProviderConfig): boolean {
  if (config.kind === "ollama") return true;
  try {
    const host = new URL(config.baseUrl ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".local");
  } catch {
    return false;
  }
}

/**
 * Settings of an earlier version, one provider per use (`main`, `local`, `embeddings`,
 * `indexing`, each with its own key), as keys given once and a model for each use.
 */
export function migrateAISettings(raw: Record<string, unknown>): AISettings {
  const base = { ...DEFAULT_SETTINGS.ai, ...(raw as Partial<AISettings>) };
  const keys: AIKeys = { ...(base.keys ?? {}) };
  const models: AISettings["models"] = { ...(base.models ?? {}) };
  const old = raw as {
    main?: ProviderConfig;
    local?: ProviderConfig;
    embeddings?: ProviderConfig;
    indexing?: ProviderConfig;
  };
  /** The provider of an earlier configuration, its key kept (the first one given wins). */
  const provider = (config: ProviderConfig): KeyProvider | undefined => {
    if (config.kind === "anthropic") {
      if (config.apiKey) keys.anthropic ??= config.apiKey;
      return "anthropic";
    }
    if (isLocal(config)) {
      keys.ollama ??= { baseUrl: config.baseUrl || DEFAULT_OLLAMA_URL };
      return "ollama";
    }
    if (isMistralUrl(config.baseUrl)) {
      if (config.apiKey) keys.mistral ??= config.apiKey;
      return keys.mistral ? "mistral" : undefined;
    }
    if (!config.baseUrl) return undefined;
    keys.openai ??= {
      baseUrl: config.baseUrl,
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    };
    return "openai";
  };
  const choose = (use: ModelUse, config: ProviderConfig | undefined, fallback: string): void => {
    if (!config) return;
    const p = provider(config);
    if (!p || models[use]) return;
    models[use] = {
      provider: p,
      model: config.model || fallback,
      ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
    };
  };
  choose(
    "chat",
    old.main,
    old.main?.kind === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_OLLAMA_MODEL,
  );
  choose("local", old.local, DEFAULT_OLLAMA_MODEL);
  choose("embeddings", old.embeddings, DEFAULT_EMBEDDING_MODEL);
  if (old.indexing) {
    const p = provider(old.indexing);
    if (p && old.indexing.model && base.indexingPreset === CUSTOM_INDEX_PRESET)
      models.indexing ??= { provider: p, model: old.indexing.model };
  }
  const {
    main: _main,
    local: _local,
    embeddings: _embeddings,
    indexing: _indexing,
    ...rest
  } = base as AISettings & typeof old;
  return { ...rest, keys, models };
}

export async function loadSettings(): Promise<Settings> {
  try {
    const stored = await getSettingsRecord();
    return stored
      ? {
          ...DEFAULT_SETTINGS,
          ...stored,
          ai: migrateAISettings((stored.ai ?? {}) as unknown as Record<string, unknown>),
        }
      : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await putSettingsRecord(settings);
}

/** The provider configuration of a model, if the key of its provider is given. */
export function providerConfig(
  settings: Settings,
  choice: ModelChoice | undefined,
): ProviderConfig | undefined {
  if (!choice?.model) return undefined;
  const { keys } = settings.ai;
  const effort = choice.reasoningEffort ? { reasoningEffort: choice.reasoningEffort } : {};
  switch (choice.provider) {
    case "mistral":
      return keys.mistral
        ? {
            kind: "openai",
            baseUrl: DEFAULT_MISTRAL_URL,
            apiKey: keys.mistral,
            model: choice.model,
            label: "Mistral",
            ...effort,
          }
        : undefined;
    case "anthropic":
      return keys.anthropic
        ? { kind: "anthropic", apiKey: keys.anthropic, model: choice.model }
        : undefined;
    case "openai":
      return keys.openai?.baseUrl
        ? {
            kind: "openai",
            baseUrl: keys.openai.baseUrl,
            model: choice.model,
            ...(keys.openai.apiKey ? { apiKey: keys.openai.apiKey } : {}),
            ...effort,
          }
        : undefined;
    case "ollama":
      return keys.ollama
        ? {
            kind: "ollama",
            baseUrl: keys.ollama.baseUrl || DEFAULT_OLLAMA_URL,
            model: choice.model,
          }
        : undefined;
  }
}

/**
 * The model of a use: the one chosen, if the key of its provider is still given; else the default
 * of the keys given — Claude then Mistral for the conversations, the local server for private
 * content, Mistral for the search by meaning and the transcription. The indexing takes its
 * preset (see `indexingConfig`).
 */
export function modelFor(settings: Settings, use: ModelUse): ModelChoice | undefined {
  const { keys, models } = settings.ai;
  const chosen = models[use];
  if (chosen && providerConfig(settings, chosen)) return chosen;
  switch (use) {
    case "chat":
      if (keys.anthropic) return { provider: "anthropic", model: DEFAULT_ANTHROPIC_MODEL };
      if (keys.mistral) return { provider: "mistral", model: DEFAULT_MISTRAL_CHAT_MODEL };
      return undefined;
    case "local":
      return keys.ollama ? { provider: "ollama", model: DEFAULT_OLLAMA_MODEL } : undefined;
    case "embeddings":
      return keys.mistral ? { provider: "mistral", model: DEFAULT_EMBEDDING_MODEL } : undefined;
    case "transcription":
      return keys.mistral ? { provider: "mistral", model: DEFAULT_TRANSCRIPTION_MODEL } : undefined;
    case "indexing":
      return undefined;
  }
}

/** Provider of Eugenia's conversations and tasks. */
export function mainConfig(settings: Settings): ProviderConfig | undefined {
  return providerConfig(settings, modelFor(settings, "chat"));
}

/** Local provider, for private content. */
export function localConfig(settings: Settings): ProviderConfig | undefined {
  return providerConfig(settings, modelFor(settings, "local"));
}

/** Provider of the search by meaning (embeddings). */
export function embeddingConfig(settings: Settings): ProviderConfig | undefined {
  return providerConfig(settings, modelFor(settings, "embeddings"));
}

/** Provider of the transcription of recordings. */
export function transcriptionConfig(settings: Settings): ProviderConfig | undefined {
  return providerConfig(settings, modelFor(settings, "transcription"));
}

export function hasAI(settings: Settings): boolean {
  return Boolean(mainConfig(settings) || localConfig(settings));
}

export function hasEmbeddings(settings: Settings): boolean {
  return Boolean(embeddingConfig(settings)?.model);
}

/** The embedding model of the search by meaning. */
export function embeddingModel(settings: Settings): string | undefined {
  return embeddingConfig(settings)?.model;
}

export function hasTranscription(settings: Settings): boolean {
  return transcriptionConfig(settings) !== undefined;
}

export const CUSTOM_INDEX_PRESET = "custom";

/**
 * Provider of the indexing of references: the Mistral model of the chosen preset (or of `preset`,
 * to index with another one), with the Mistral key; with the `custom` preset, the model chosen
 * for the indexing, of any provider whose key is given.
 */
export function indexingConfig(settings: Settings, preset?: string): ProviderConfig | undefined {
  const chosen = preset ?? settings.ai.indexingPreset ?? DEFAULT_INDEX_PRESET;
  if (chosen === CUSTOM_INDEX_PRESET) return providerConfig(settings, settings.ai.models.indexing);
  const found = indexPreset(chosen) ?? indexPreset(DEFAULT_INDEX_PRESET)!;
  return providerConfig(settings, {
    provider: "mistral",
    model: found.model,
    ...(found.reasoningEffort ? { reasoningEffort: found.reasoningEffort } : {}),
  });
}

export function hasIndexing(settings: Settings): boolean {
  return indexingConfig(settings) !== undefined;
}
