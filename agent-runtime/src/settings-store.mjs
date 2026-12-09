// Which models the learner has enabled per provider, which one the faculty
// uses right now, and which one dreams (memory upkeep). Stored as JSON in
// OPENLMS_HOME/agents/settings.json.
import fs from "node:fs";

import { writePrivateFile } from "./config.mjs";
import { findModel } from "./models.mjs";

export const PROVIDER_IDS = ["openai", "anthropic"];
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

export function defaultSettings() {
  return {
    version: 1,
    providers: {
      openai: { enabledModels: null },
      anthropic: { enabledModels: null },
    },
    selection: { provider: "anthropic", model: null, effort: "high" },
    // Dreams and compaction run in the background, so they can use a stronger
    // model than the live faculty. Opus 5.5 is what Anthropic's dreaming docs use.
    // `hour`: the local hour the nightly dream starts.
    dreaming: { provider: "anthropic", model: "claude-opus-5-5", effort: "medium", hour: 3 },
  };
}

function cleanSelection(current, patch, { allowNullModel = true } = {}) {
  const next = { ...current, ...patch };
  if (!PROVIDER_IDS.includes(next.provider)) throw Object.assign(new Error("unknown provider"), { status: 422 });
  if ((next.model !== null || !allowNullModel) && (typeof next.model !== "string" || !next.model)) {
    throw Object.assign(new Error("model must be a model id"), { status: 422 });
  }
  if (next.effort !== null && !EFFORTS.includes(next.effort)) {
    throw Object.assign(new Error(`effort must be one of ${EFFORTS.join(", ")}`), { status: 422 });
  }
  return { provider: next.provider, model: next.model, effort: next.effort };
}

function cleanHour(hour) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw Object.assign(new Error("hour must be 0-23"), { status: 422 });
  return hour;
}

function cleanIds(list) {
  if (list === null) return null;
  if (!Array.isArray(list)) throw Object.assign(new Error("enabledModels must be a list"), { status: 422 });
  const ids = [];
  for (const id of list) {
    if (typeof id !== "string" || !/^[A-Za-z0-9._:\-[\]/]{1,120}$/.test(id)) {
      throw Object.assign(new Error(`invalid model id: ${id}`), { status: 422 });
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export class SettingsStore {
  constructor(file) {
    this.file = file;
    this.cache = null;
  }

  read() {
    if (this.cache) return structuredClone(this.cache);
    let settings = defaultSettings();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      settings = {
        ...settings,
        ...parsed,
        providers: { ...settings.providers, ...(parsed.providers || {}) },
        selection: { ...settings.selection, ...(parsed.selection || {}) },
        dreaming: { ...settings.dreaming, ...(parsed.dreaming || {}) },
      };
    } catch {
      // first run or unreadable: defaults
    }
    this.cache = settings;
    return structuredClone(settings);
  }

  write(settings) {
    writePrivateFile(this.file, `${JSON.stringify(settings, null, 2)}\n`);
    this.cache = settings;
    return structuredClone(settings);
  }

  /** Apply a partial update from the Settings page or the faculty model picker. */
  update(patch) {
    const settings = this.read();
    if (patch.providers) {
      for (const [id, value] of Object.entries(patch.providers)) {
        if (!PROVIDER_IDS.includes(id)) throw Object.assign(new Error(`unknown provider ${id}`), { status: 422 });
        if (value && "enabledModels" in value) settings.providers[id].enabledModels = cleanIds(value.enabledModels);
      }
    }
    if (patch.selection) settings.selection = cleanSelection(settings.selection, patch.selection);
    if (patch.dreaming) {
      const { hour, ...choice } = patch.dreaming;
      settings.dreaming = {
        ...cleanSelection(settings.dreaming, choice, { allowNullModel: false }),
        hour: hour === undefined ? settings.dreaming.hour : cleanHour(hour),
      };
    }
    return this.write(settings);
  }
}

/**
 * The models a provider exposes to the faculty picker. Before the learner has
 * chosen any, the provider's default model (or its first) is on.
 */
export function effectiveEnabledModels(settings, providerId, models) {
  const chosen = settings.providers[providerId]?.enabledModels;
  if (Array.isArray(chosen)) return models.filter((m) => chosen.includes(m.id)).map((m) => m.id);
  const fallback = models.find((m) => m.isDefault) || models[0];
  return fallback ? [fallback.id] : [];
}

/**
 * Resolve the model + effort for a run: explicit request, else the saved
 * selection, held to the models enabled in Settings. With the provider's model
 * list, a model that was switched off falls back to the first enabled one (the
 * same model the Faculty picker shows), and the effort to one it supports.
 */
export function resolveSelection(settings, request = {}, models = null) {
  const provider = request.provider || settings.selection.provider;
  const sameProvider = provider === settings.selection.provider;
  let model = request.model || (sameProvider ? settings.selection.model : null);
  let effort = request.effort || (sameProvider ? settings.selection.effort : null);
  if (Array.isArray(models) && models.length) {
    const enabled = effectiveEnabledModels(settings, provider, models);
    if (!enabled.length) {
      throw Object.assign(new Error(`No ${provider} models are enabled. Enable one in Settings > AI Providers.`), { status: 422 });
    }
    if (!model || !enabled.includes(model)) model = enabled[0];
    const info = models.find((m) => m.id === model);
    const efforts = info?.efforts || [];
    if (efforts.length && !efforts.includes(effort)) {
      effort = efforts.includes("high") ? "high" : efforts.includes(info.defaultEffort) ? info.defaultEffort : efforts[0];
    } else if (!efforts.length && info) {
      effort = null;
    }
  }
  return { provider, model, effort };
}

function pickEffort(info, wanted) {
  const efforts = info?.efforts || [];
  if (!efforts.length) return info ? null : wanted;
  if (efforts.includes(wanted)) return wanted;
  if (efforts.includes("medium")) return "medium";
  return efforts.includes(info.defaultEffort) ? info.defaultEffort : efforts[0];
}

/**
 * Resolve the model + effort for a dream or compaction run. Any model the
 * provider lists may dream, enabled for the faculty or not. A model the
 * provider no longer lists falls back to the faculty's model for it.
 */
export function resolveDreamSelection(settings, models = null) {
  const { provider, model, effort } = settings.dreaming;
  if (!Array.isArray(models) || !models.length) return { provider, model, effort };
  const info = findModel(models, model);
  if (!info) {
    const fallback = resolveSelection(settings, { provider }, models);
    return { ...fallback, effort: pickEffort(models.find((m) => m.id === fallback.model), effort) };
  }
  return { provider, model: info.id, effort: pickEffort(info, effort) };
}
