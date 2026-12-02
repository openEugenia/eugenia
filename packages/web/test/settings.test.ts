import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  embeddingConfig,
  hasAI,
  indexingConfig,
  localConfig,
  mainConfig,
  migrateAISettings,
  modelFor,
  transcriptionConfig,
  type Settings,
} from "../src/lib/settings.ts";

const MISTRAL = "https://api.mistral.ai/v1";

function withAI(ai: Partial<Settings["ai"]>): Settings {
  return { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, ...ai } };
}

describe("AI settings: one key per provider", () => {
  it("does everything with a Mistral key alone", () => {
    const settings = withAI({ keys: { mistral: "mk" } });
    expect(hasAI(settings)).toBe(true);
    expect(mainConfig(settings)).toEqual({
      kind: "openai",
      baseUrl: MISTRAL,
      apiKey: "mk",
      model: "mistral-medium-latest",
      label: "Mistral",
    });
    expect(embeddingConfig(settings)).toMatchObject({ apiKey: "mk", model: "mistral-embed" });
    expect(transcriptionConfig(settings)).toMatchObject({
      apiKey: "mk",
      model: "voxtral-mini-latest",
    });
    // The indexing preset, Mistral Small without reasoning by default.
    expect(indexingConfig(settings)).toMatchObject({
      apiKey: "mk",
      model: "mistral-small-latest",
      reasoningEffort: "none",
    });
    expect(localConfig(settings)).toBeUndefined();
  });

  it("prefers Claude for the conversations when its key is given, and the model chosen", () => {
    const both = withAI({ keys: { mistral: "mk", anthropic: "ak" } });
    expect(mainConfig(both)).toEqual({ kind: "anthropic", apiKey: "ak", model: "claude-opus-5-5" });
    // The other uses stay with Mistral.
    expect(embeddingConfig(both)?.apiKey).toBe("mk");
    const chosen = withAI({
      keys: { mistral: "mk", anthropic: "ak" },
      models: { chat: { provider: "mistral", model: "mistral-large-latest" } },
    });
    expect(mainConfig(chosen)).toMatchObject({ apiKey: "mk", model: "mistral-large-latest" });
    // A model whose key is no longer given: the default of the keys given.
    const gone = withAI({
      keys: { anthropic: "ak" },
      models: { chat: { provider: "mistral", model: "mistral-large-latest" } },
    });
    expect(modelFor(gone, "chat")).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
  });

  it("takes the local server for private content, and another model for the indexing", () => {
    const settings = withAI({
      keys: { mistral: "mk", ollama: { baseUrl: "http://localhost:11434/v1" } },
      indexingPreset: "custom",
      models: { indexing: { provider: "ollama", model: "qwen3" } },
    });
    expect(localConfig(settings)).toEqual({
      kind: "ollama",
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.1",
    });
    expect(indexingConfig(settings)).toMatchObject({ kind: "ollama", model: "qwen3" });
    // Without any key: no AI.
    expect(hasAI(withAI({}))).toBe(false);
    expect(indexingConfig(withAI({}))).toBeUndefined();
  });

  it("reads the settings of an earlier version, one provider per use", () => {
    const ai = migrateAISettings({
      main: { kind: "anthropic", apiKey: "ak", model: "claude-sonnet-5-5" },
      local: { kind: "ollama", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
      embeddings: { kind: "openai", baseUrl: MISTRAL, apiKey: "mk", model: "mistral-embed" },
      indexing: { kind: "openai", baseUrl: MISTRAL, model: "magistral-medium-latest" },
      indexingPreset: "custom",
      autoIndex: false,
      localOnlyForPrivate: true,
      remoteWarningAcknowledged: true,
    });
    expect(ai.keys).toEqual({
      anthropic: "ak",
      mistral: "mk",
      ollama: { baseUrl: "http://localhost:11434/v1" },
    });
    expect(ai.models).toEqual({
      chat: { provider: "anthropic", model: "claude-sonnet-5-5" },
      local: { provider: "ollama", model: "llama3.1" },
      embeddings: { provider: "mistral", model: "mistral-embed" },
      indexing: { provider: "mistral", model: "magistral-medium-latest" },
    });
    expect(ai).toMatchObject({
      indexingPreset: "custom",
      autoIndex: false,
      localOnlyForPrivate: true,
      remoteWarningAcknowledged: true,
    });
    expect(ai).not.toHaveProperty("main");
    // An OpenAI-compatible server keeps its address and its key.
    const other = migrateAISettings({
      main: { kind: "openai", baseUrl: "https://llm.example/v1", apiKey: "ok", model: "big" },
    });
    expect(other.keys).toEqual({ openai: { baseUrl: "https://llm.example/v1", apiKey: "ok" } });
    expect(mainConfig(withAI(other))).toMatchObject({ baseUrl: "https://llm.example/v1" });
    // Settings already in the new format stay as they are.
    expect(migrateAISettings({ ...DEFAULT_SETTINGS.ai, keys: { mistral: "mk" } }).keys).toEqual({
      mistral: "mk",
    });
  });
});
