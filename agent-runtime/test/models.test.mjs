import assert from "node:assert/strict";
import { test } from "node:test";

import { findModel, latestPerFamily, MODEL_FAMILIES } from "../src/models.mjs";
import { defaultSettings, resolveDreamSelection } from "../src/settings-store.mjs";

const m = (id, displayName) => ({ id, displayName });

test("OpenAI offers only the newest Sol, Astra, Terra and Luna", () => {
  const listed = [
    m("gpt-6.2-sol", "GPT-6.2-Sol"), m("gpt-6.2-astra", "GPT-6.2-Astra"), m("gpt-6.1-terra", "GPT-6.1 Terra"),
    m("gpt-6.1-sol", "GPT-6.1-Sol"), m("gpt-6-astra", "GPT-6-Astra"), m("gpt-6-luna", "GPT-6-Luna"),
    m("gpt-5.6-luna", "GPT-5.6-Luna"), m("codex-mini", "Codex Mini"),
  ];
  assert.deepEqual(latestPerFamily(listed, MODEL_FAMILIES.openai).map((x) => x.id), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"]);
});

test("Anthropic offers only the newest Opus, Sonnet, Fable and Haiku, as their aliases", () => {
  const listed = [
    m("opus", "Opus 5.5"), m("sonnet", "Sonnet 5.5"), m("fable", "Fable 5.2"), m("haiku", "Haiku 5.5"),
    m("claude-fable-5-1", "Fable 5.1"), m("claude-haiku-4-5-20251001", "Haiku 4.5"), m("claude-opus-5-5", "Opus 5.5"),
    m("claude-opus-4-8", "Opus 4.8"), m("claude-sonnet-4-6", "Sonnet 4.6"),
  ];
  assert.deepEqual(latestPerFamily(listed, MODEL_FAMILIES.anthropic).map((x) => x.id), ["opus", "sonnet", "fable", "haiku"]);
});

test("a saved dreaming model finds the listed model of its family", () => {
  const aliases = [
    { id: "opus", displayName: "Opus 5.5", efforts: ["low", "medium", "high"] },
    { id: "haiku", displayName: "Haiku 5.5", efforts: [] },
  ];
  assert.equal(findModel(aliases, "claude-opus-5-5").id, "opus");
  assert.equal(findModel([m("claude-opus-5-5", "Opus 5.5")], "opus").id, "claude-opus-5-5");
  assert.equal(findModel(aliases, "claude-sonnet-5-5"), null);
  // The default (Opus 5.5, medium) resolves to the harness's alias.
  assert.deepEqual(resolveDreamSelection(defaultSettings(), aliases), { provider: "anthropic", model: "opus", effort: "medium" });
});
