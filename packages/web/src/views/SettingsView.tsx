/**
 * Settings: GitHub token, AI keys (each given once) and the model of each use, local AI for
 * private content, offline data (§9.2, view 11).
 */
import { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Trash2 } from "lucide-react";
import {
  CLAUDE_MODELS,
  DEFAULT_INDEX_PRESET,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  INDEX_MODEL_PRESETS,
  MISTRAL_CHAT_MODELS,
  MISTRAL_EMBEDDING_MODELS,
  MISTRAL_TRANSCRIPTION_MODELS,
  type ModelOption,
} from "@openeugenia/ai/constants";
import { embedTexts } from "@openeugenia/mood";
import { forgetRepo, listRecents, localSize, type RecentWiki } from "../lib/db.ts";
import { formatBytes } from "../lib/format.ts";
import { GitHubClient } from "../lib/github.ts";
import { href } from "../lib/router.ts";
import {
  CUSTOM_INDEX_PRESET,
  hasAI,
  indexingConfig,
  keyedProviders,
  modelFor,
  PROVIDER_LABELS,
  providerConfig,
  type AIKeys,
  type KeyProvider,
  type ModelChoice,
  type ModelUse,
  type Settings,
  type Theme,
} from "../lib/settings.ts";
import { useSettings } from "../store/settings.ts";
import { confirmDialog, errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

/** The models offered for each use, by provider (none: a model typed by the user). */
const CATALOG: Record<ModelUse, Partial<Record<KeyProvider, readonly ModelOption[]>>> = {
  chat: { mistral: MISTRAL_CHAT_MODELS, anthropic: CLAUDE_MODELS, openai: [], ollama: [] },
  indexing: { mistral: MISTRAL_CHAT_MODELS, anthropic: CLAUDE_MODELS, openai: [], ollama: [] },
  local: { ollama: [] },
  embeddings: { mistral: MISTRAL_EMBEDDING_MODELS, openai: [], ollama: [] },
  transcription: { mistral: MISTRAL_TRANSCRIPTION_MODELS, openai: [] },
};

const USE_LABELS: Record<ModelUse, string> = {
  chat: "Conversations and tasks",
  local: "Local model",
  indexing: "Indexing model",
  embeddings: "Search by meaning",
  transcription: "Transcription of recordings",
};

/** Half a second of silence (WAV, 16 kHz, mono): enough to test a transcription model. */
function silence(): Blob {
  const samples = 8000;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string): void =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Blob([buffer], { type: "audio/wav" });
}

/** Tests the model of a use: a word, a vector, or a short recording. */
async function testModel(settings: Settings, use: ModelUse): Promise<void> {
  const config =
    use === "indexing"
      ? indexingConfig(settings)
      : providerConfig(settings, modelFor(settings, use));
  if (!config) return;
  const { createProvider, embedderOf } = await import("@openeugenia/ai");
  const provider = createProvider(config);
  const started = Date.now();
  let result: string;
  if (use === "embeddings") {
    const [vector] = await embedTexts(embedderOf(provider), ["Connection test"]);
    result = `vectors of ${vector!.length} dimensions`;
  } else if (use === "transcription") {
    if (!provider.transcribe) throw new Error(`${provider.info.label} does not transcribe.`);
    await provider.transcribe(silence(), { name: "test.wav" });
    result = "ready to transcribe";
  } else {
    const text = await provider.complete({
      system: "You are a connection test.",
      messages: [{ role: "user", content: "Only answer: OK" }],
      maxTokens: 2000,
    });
    result = `"${text.slice(0, 40)}"`;
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  toast(
    `${provider.info.label} answers (${provider.info.model}, ${seconds} s): ${result}`,
    "success",
  );
}

/** The keys of the providers: each one given once, for everything its provider does. */
function KeysEditor({ keys, onChange }: { keys: AIKeys; onChange(next: AIKeys): void }) {
  const set = <K extends keyof AIKeys>(key: K, value: AIKeys[K] | undefined): void => {
    const next = { ...keys };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next);
  };
  return (
    <div className="form-grid">
      <div className="oe-field">
        <label className="oe-label" htmlFor="key-mistral">
          Mistral API key
        </label>
        <input
          id="key-mistral"
          className="oe-input"
          type="password"
          autoComplete="off"
          value={keys.mistral ?? ""}
          onChange={(e) => set("mistral", e.target.value.trim() || undefined)}
          placeholder="key from console.mistral.ai"
        />
        <span className="oe-help">
          Enough for everything: Eugenia's conversations, the indexing of your references, the
          search by meaning and the transcription of recordings. Mistral offers free, rate-limited
          access: create a key on{" "}
          <a href="https://console.mistral.ai/api-keys" target="_blank" rel="noopener noreferrer">
            console.mistral.ai
          </a>
          .
        </span>
      </div>
      <div className="oe-field">
        <label className="oe-label" htmlFor="key-anthropic">
          Claude API key
        </label>
        <input
          id="key-anthropic"
          className="oe-input"
          type="password"
          autoComplete="off"
          value={keys.anthropic ?? ""}
          onChange={(e) => set("anthropic", e.target.value.trim() || undefined)}
          placeholder="sk-ant-…"
        />
        <span className="oe-help">Optional: Claude for the conversations, if you prefer it.</span>
      </div>
      <details className="settings-more" open={Boolean(keys.openai || keys.ollama)}>
        <summary>Other servers</summary>
        <div className="form-row">
          <div className="oe-field">
            <label className="oe-label" htmlFor="key-openai-url">
              OpenAI-compatible server URL
            </label>
            <input
              id="key-openai-url"
              className="oe-input"
              value={keys.openai?.baseUrl ?? ""}
              placeholder="https://…/v1"
              onChange={(e) => {
                const baseUrl = e.target.value.trim();
                set(
                  "openai",
                  baseUrl || keys.openai?.apiKey ? { ...keys.openai, baseUrl } : undefined,
                );
              }}
            />
          </div>
          <div className="oe-field">
            <label className="oe-label" htmlFor="key-openai">
              Its API key
            </label>
            <input
              id="key-openai"
              className="oe-input"
              type="password"
              autoComplete="off"
              value={keys.openai?.apiKey ?? ""}
              placeholder="provider key"
              onChange={(e) => {
                const apiKey = e.target.value.trim();
                const baseUrl = keys.openai?.baseUrl ?? "";
                set(
                  "openai",
                  baseUrl || apiKey ? { baseUrl, ...(apiKey ? { apiKey } : {}) } : undefined,
                );
              }}
            />
          </div>
        </div>
        <div className="oe-field">
          <label className="oe-label" htmlFor="key-ollama">
            Local server URL (Ollama…)
          </label>
          <input
            id="key-ollama"
            className="oe-input"
            value={keys.ollama?.baseUrl ?? ""}
            placeholder={DEFAULT_OLLAMA_URL}
            onChange={(e) => {
              const baseUrl = e.target.value.trim();
              set("ollama", baseUrl ? { baseUrl } : undefined);
            }}
          />
          <span className="oe-help">
            A model on your computer, for your private content. Ollama must allow the app's origin:
            start it with <code>OLLAMA_ORIGINS={location.origin}</code>.
          </span>
        </div>
      </details>
      <span className="oe-help">
        Kept in this browser only, each key is sent only to its provider.
      </span>
    </div>
  );
}

/**
 * The model of a use, among those of the providers whose key is given (or another model of one
 * of them, typed); "Automatic" takes the default of the keys given.
 */
function ModelPicker({
  use,
  draft,
  onChange,
  automatic = true,
}: {
  use: ModelUse;
  draft: Settings;
  onChange(next: Settings): void;
  /** The automatic choice is offered (not for the indexing with another model). */
  automatic?: boolean;
}) {
  const [testing, setTesting] = useState(false);
  const catalog = CATALOG[use];
  const providers = keyedProviders(draft.ai.keys).filter((p) => catalog[p] !== undefined);
  const chosen = draft.ai.models[use];
  const known = (choice: ModelChoice): boolean =>
    (catalog[choice.provider] ?? []).some((o) => o.model === choice.model);
  const value = !chosen
    ? ""
    : known(chosen)
      ? `${chosen.provider}:${chosen.model}`
      : `${chosen.provider}:*`;
  const effective = use === "indexing" && !automatic ? chosen : modelFor(draft, use);
  const set = (choice: ModelChoice | undefined): void => {
    const models = { ...draft.ai.models };
    if (choice) models[use] = choice;
    else delete models[use];
    onChange({ ...draft, ai: { ...draft.ai, models } });
  };
  const label = (choice: ModelChoice): string => {
    const option = (catalog[choice.provider] ?? []).find((o) => o.model === choice.model);
    return `${option?.label ?? choice.model} (${PROVIDER_LABELS[choice.provider]})`;
  };
  const id = `model-${use}`;
  const configured =
    use === "indexing" && !automatic
      ? providerConfig(draft, chosen) !== undefined
      : effective !== undefined && providerConfig(draft, effective) !== undefined;
  return (
    <div className="form-row model-picker">
      <div className="oe-field">
        <label className="oe-label" htmlFor={id}>
          {USE_LABELS[use]}
        </label>
        <select
          id={id}
          className="oe-select"
          value={value}
          disabled={providers.length === 0}
          onChange={(e) => {
            const [provider, model] = e.target.value.split(/:(.*)/s) as [KeyProvider, string];
            if (!e.target.value) set(undefined);
            else if (model === "*")
              set({
                provider,
                model:
                  chosen?.provider === provider
                    ? chosen.model
                    : provider === "ollama"
                      ? DEFAULT_OLLAMA_MODEL
                      : "",
              });
            else set({ provider, model });
          }}
        >
          {providers.length === 0 ? (
            <option value="">Give a key above first</option>
          ) : (
            (automatic || !chosen) && (
              <option value="">
                {automatic
                  ? `Automatic${effective && !chosen ? ` — ${label(effective)}` : ""}`
                  : "Choose a model"}
              </option>
            )
          )}
          {providers.map((p) => (
            <optgroup key={p} label={PROVIDER_LABELS[p]}>
              {(catalog[p] ?? []).map((o) => (
                <option key={o.model} value={`${p}:${o.model}`}>
                  {o.label}
                  {o.description ? ` — ${o.description}` : ""}
                </option>
              ))}
              <option value={`${p}:*`}>
                {(catalog[p] ?? []).length > 0 ? "Another model…" : "A model of this server…"}
              </option>
            </optgroup>
          ))}
        </select>
      </div>
      {chosen && !known(chosen) && (
        <div className="oe-field">
          <label className="oe-label" htmlFor={`${id}-name`}>
            Model name
          </label>
          <input
            id={`${id}-name`}
            className="oe-input"
            value={chosen.model}
            placeholder={chosen.provider === "ollama" ? DEFAULT_OLLAMA_MODEL : "model name"}
            onChange={(e) => set({ ...chosen, model: e.target.value.trim() })}
          />
        </div>
      )}
      {configured && (
        <div className="oe-field model-picker__test">
          <button
            type="button"
            className="oe-button oe-button--secondary oe-button--sm"
            disabled={testing}
            onClick={() => {
              setTesting(true);
              testModel(draft, use)
                .catch((error: unknown) => toast(errorMessage(error), "error"))
                .finally(() => setTesting(false));
            }}
          >
            {testing ? "Testing…" : "Test"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Model of the indexing of references: a Mistral preset, from Ministral to Mistral Large, with or
 * without reasoning, or another model of a provider whose key is given.
 */
function IndexingEditor({ draft, onChange }: { draft: Settings; onChange(next: Settings): void }) {
  const preset = draft.ai.indexingPreset ?? DEFAULT_INDEX_PRESET;
  const effective = indexingConfig(draft);
  return (
    <div className="form-grid">
      <fieldset className="oe-field preset-list">
        <legend className="oe-label">Indexing model</legend>
        {INDEX_MODEL_PRESETS.map((p) => (
          <label key={p.id} className="check">
            <input
              type="radio"
              name="indexing-preset"
              checked={preset === p.id}
              onChange={() => onChange({ ...draft, ai: { ...draft.ai, indexingPreset: p.id } })}
            />
            <span>
              <strong>{p.label}</strong>
              {p.id === DEFAULT_INDEX_PRESET ? " (recommended)" : ""}
              <span className="muted small"> — {p.description}</span>
            </span>
          </label>
        ))}
        <label className="check">
          <input
            type="radio"
            name="indexing-preset"
            checked={preset === CUSTOM_INDEX_PRESET}
            onChange={() =>
              onChange({ ...draft, ai: { ...draft.ai, indexingPreset: CUSTOM_INDEX_PRESET } })
            }
          />
          <span>
            <strong>Another model</strong>
            <span className="muted small"> — of a provider whose key is given</span>
          </span>
        </label>
      </fieldset>
      {preset === CUSTOM_INDEX_PRESET && (
        <ModelPicker use="indexing" draft={draft} onChange={onChange} automatic={false} />
      )}
      {effective ? (
        <span className="muted small">
          Indexing with {effective.model}
          {effective.reasoningEffort ? ` (reasoning: ${effective.reasoningEffort})` : ""}.
        </span>
      ) : (
        <p className="muted small">
          Give a Mistral key above to index your references (without it, Eugenia's model does it).
        </p>
      )}
    </div>
  );
}

export function SettingsView() {
  const { settings, update } = useSettings();
  const [draft, setDraft] = useState<Settings>(settings);
  const [login, setLogin] = useState<string | null>(null);
  const [recents, setRecents] = useState<(RecentWiki & { size: number })[]>([]);
  const forgetCurrent = useWiki((s) => s.forget);
  const currentKey = useWiki((s) => s.workspace?.key);

  useEffect(() => setDraft(settings), [settings]);
  useEffect(() => {
    void (async () => {
      const list = await listRecents().catch(() => []);
      setRecents(
        await Promise.all(
          list.map(async (r) => ({ ...r, size: await localSize(r.key).catch(() => 0) })),
        ),
      );
    })();
  }, []);

  const save = async (): Promise<void> => {
    await update(() => draft);
    // First AI configuration: ask right away how private nodes should be processed (§11.1).
    if (hasAI(draft) && draft.ai.localOnlyForPrivate === null) {
      const { ensurePrivacyChoice } = await import("../lib/ai.ts");
      await ensurePrivacyChoice();
    }
    toast("Settings saved.", "success");
  };

  const testToken = async (): Promise<void> => {
    try {
      const user = await new GitHubClient(draft.githubToken).getUser();
      setLogin(user.login);
      toast(`Valid token: signed in as ${user.login}.`, "success");
    } catch (error) {
      setLogin(null);
      toast(errorMessage(error), "error");
    }
  };

  const forget = async (wiki: RecentWiki): Promise<void> => {
    const ok = await confirmDialog({
      title: "Forget this wiki on this device",
      body: `The local copy of ${wiki.repo} and its unsaved changes will be erased from this browser. The GitHub repository is not modified.`,
      confirmLabel: "Forget",
      danger: true,
    });
    if (!ok) return;
    if (wiki.key === currentKey) await forgetCurrent();
    else await forgetRepo(wiki.key);
    setRecents((list) => list.filter((r) => r.key !== wiki.key));
    toast("Local copy erased.", "success");
  };

  const ai = draft.ai;
  return (
    <div className="page">
      <h1>Settings</h1>
      <p className="muted">
        These settings stay in this browser: they are never written to your repositories.
      </p>

      <section className="section oe-card">
        <h2 className="oe-card__title">
          <KeyRound aria-hidden="true" style={{ display: "inline", verticalAlign: "-0.15em" }} />{" "}
          GitHub access
        </h2>
        <div className="oe-field">
          <label className="oe-label" htmlFor="token">
            Personal access token (fine-grained)
          </label>
          <input
            id="token"
            className="oe-input"
            type="password"
            autoComplete="off"
            value={draft.githubToken ?? ""}
            onChange={(e) => {
              const githubToken = e.target.value.trim();
              setDraft((d) => {
                const next = { ...d };
                if (githubToken) next.githubToken = githubToken;
                else delete next.githubToken;
                return next;
              });
            }}
            placeholder="github_pat_…"
          />
          <span className="oe-help">
            Create it on{" "}
            <a
              href="https://github.com/settings/personal-access-tokens/new"
              target="_blank"
              rel="noopener noreferrer"
            >
              github.com/settings/personal-access-tokens
            </a>{" "}
            : access to the <strong>private repository</strong> of your wiki only, with the
            "Contents: read and write" permission (and "Workflows" to set up automatic publication
            from the app).
          </span>
        </div>
        <div className="actions actions--start">
          <button
            type="button"
            className="oe-button oe-button--secondary oe-button--sm"
            disabled={!draft.githubToken}
            onClick={() => void testToken()}
          >
            Check the token
          </button>
          {login && (
            <span
              className="small"
              style={{ display: "inline-flex", gap: "0.35rem", alignItems: "center" }}
            >
              <CheckCircle2 aria-hidden="true" style={{ color: "var(--oe-color-success)" }} />{" "}
              {login}
            </span>
          )}
        </div>
      </section>

      <section className="section oe-card">
        <h2 className="oe-card__title">Eugenia (AI)</h2>
        <p className="muted small">
          Give each key once: Eugenia then uses it for everything its provider does. Calls go
          directly from your browser to the provider, with your key.
        </p>
        <KeysEditor
          keys={ai.keys}
          onChange={(keys) => setDraft((d) => ({ ...d, ai: { ...d.ai, keys } }))}
        />
        <h3 style={{ fontSize: "var(--oe-font-size-md)" }}>Models</h3>
        <p className="muted small">
          Each use takes a model of a provider whose key is given; "Automatic" picks the best one
          available.
        </p>
        <ModelPicker use="chat" draft={draft} onChange={setDraft} />
        <ModelPicker use="embeddings" draft={draft} onChange={setDraft} />
        <p className="muted small">
          Search "by meaning" finds your pages from a question or an idea, even with no word in
          common: each page gets an embedding (a vector that sums up its meaning), saved next to the
          page in your private repository and never published.
        </p>
        <ModelPicker use="transcription" draft={draft} onChange={setDraft} />
        <p className="muted small">
          A recording added to your library is transcribed into plain text, then indexed like any
          other reference.
        </p>
      </section>

      <section className="section oe-card">
        <h2 className="oe-card__title">Indexing of references</h2>
        <p className="muted small">
          Each reference of your library is read once by a model and described as a tree of
          knowledge (topics, ideas, arguments, examples, conclusions), with the knowledge worth
          extracting, saved next to the reference in your private repository, one page per node.
          Eugenia then answers your questions from this index, at low cost, without reading the
          whole reference again. The index of a public reference is published with it.
        </p>
        <IndexingEditor draft={draft} onChange={setDraft} />
      </section>

      <section className="section oe-card">
        <h2 className="oe-card__title">Private content</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={ai.localOnlyForPrivate === true}
            onChange={(e) =>
              setDraft((d) => ({ ...d, ai: { ...d.ai, localOnlyForPrivate: e.target.checked } }))
            }
          />
          <span>
            <strong>Keep my private knowledge for a local AI.</strong> Any task involving a private
            node (description, extraction, quiz, discussion, question, indexing, transcription) must
            go through the local model below; otherwise, the action is blocked.
          </span>
        </label>
        {ai.localOnlyForPrivate === null && (
          <p className="muted small">You will be asked this before Eugenia is first used.</p>
        )}
        <ModelPicker use="local" draft={draft} onChange={setDraft} />
      </section>

      <section className="section oe-card">
        <h2 className="oe-card__title">Background tasks</h2>
        <p className="muted small">
          Eugenia works in the background while you browse: she indexes your references and keeps
          the descriptions of your sub-wikis up to date, saving each result as soon as it is done.
          Follow them, or start them yourself, in her <a href={href({ name: "tasks" })}>tasks</a>.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.ai.autoIndex !== false}
            onChange={(e) =>
              setDraft((d) => ({ ...d, ai: { ...d.ai, autoIndex: e.target.checked } }))
            }
          />
          <span>Index each new reference automatically (and again when its content changes).</span>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.ai.autoSummarize !== false}
            onChange={(e) =>
              setDraft((d) => ({ ...d, ai: { ...d.ai, autoSummarize: e.target.checked } }))
            }
          />
          <span>
            Re-evaluate the stale descriptions automatically, from the deepest sub-wiki to the root,
            without asking for each one.
          </span>
        </label>
      </section>

      <section className="section oe-card">
        <h2 className="oe-card__title">Appearance</h2>
        <div className="oe-field" style={{ maxWidth: "16rem" }}>
          <label className="oe-label" htmlFor="theme">
            Theme
          </label>
          <select
            id="theme"
            className="oe-select"
            value={draft.theme}
            onChange={(e) => setDraft((d) => ({ ...d, theme: e.target.value as Theme }))}
          >
            <option value="auto">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
      </section>

      <div className="actions" style={{ marginTop: "1.5rem" }}>
        <button type="button" className="oe-button" onClick={() => void save()}>
          Save the settings
        </button>
      </div>

      <section className="section oe-card">
        <h2 className="oe-card__title">Offline data</h2>
        <p className="muted small">
          Each wiki you view is copied into this browser to work without a network. You can erase
          this copy ("forget this wiki on this device").
        </p>
        {recents.length === 0 ? (
          <p className="muted">No local copy.</p>
        ) : (
          <ul className="link-list">
            {recents.map((r) => (
              <li key={r.key}>
                <span>
                  <strong>{r.title}</strong>{" "}
                  <span className="muted small">
                    ({r.repo}, {formatBytes(r.size)})
                  </span>
                </span>
                <button
                  type="button"
                  className="oe-button oe-button--ghost oe-button--sm"
                  onClick={() => void forget(r)}
                >
                  <Trash2 aria-hidden="true" /> Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
