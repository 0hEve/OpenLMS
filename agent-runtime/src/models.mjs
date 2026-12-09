// The faculty may use one model per family: the newest. Older generations and
// other families the harness lists are not offered, and so cannot be enabled
// in Settings or used by a run.
export const MODEL_FAMILIES = {
  openai: ["sol", "astra", "terra", "luna"],
  anthropic: ["opus", "sonnet", "fable", "haiku"],
};

function familyOf(model, families) {
  const text = `${model.id} ${model.displayName || ""}`.toLowerCase();
  return families.find((family) => new RegExp(`(^|[^a-z])${family}([^a-z]|$)`).test(text)) || null;
}

function versionOf(model) {
  const match = String(model.displayName || model.id).match(/\d+(?:\.\d+)*/);
  return match ? match[0].split(".").map(Number) : [];
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

// An alias such as "opus" always tracks the newest model, so it wins a tie.
const isAlias = (model) => !/\d/.test(model.id);

/** The newest model of each family, in the order the harness listed them. */
export function latestPerFamily(models, families) {
  const best = new Map();
  for (const model of models) {
    const family = familyOf(model, families);
    if (!family) continue;
    const current = best.get(family);
    const order = current ? compareVersions(versionOf(model), versionOf(current)) : 1;
    if (order > 0 || (order === 0 && isAlias(model) && !isAlias(current))) best.set(family, model);
  }
  const keep = new Set(best.values());
  return models.filter((model) => keep.has(model));
}

/**
 * The listed model for `id`: the same id, else the listed model of its family.
 * A saved "claude-opus-5-5" still finds the harness's "opus" alias (and the
 * other way round), since each provider lists one model per family.
 */
export function findModel(models, id) {
  if (!id || !Array.isArray(models)) return null;
  const exact = models.find((m) => m.id === id);
  if (exact) return exact;
  const families = Object.values(MODEL_FAMILIES).flat();
  const family = familyOf({ id }, families);
  return family ? models.find((m) => familyOf(m, families) === family) || null : null;
}
