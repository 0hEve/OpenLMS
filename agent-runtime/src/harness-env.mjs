// The environment Codex and Claude (and every shell they start) inherit.
// script/openlms/env.sh exports the install's secrets (OPENLMS_ENCRYPTION_KEY,
// OPENLMS_JWT_KEY, OPENLMS_ADMIN_PASSWORD) and database settings into this
// process; folder rules do not hide environment variables, so they are dropped
// here. The OpenLMS MCP server gets its own explicit env (see mcp.mjs).
const DROP_PREFIXES = ["OPENLMS_", "PG"];
const DROP = new Set(["DATABASE_URL", "REDIS_URL", "SECRET_KEY_BASE", "RAILS_MASTER_KEY", "CANVAS_LMS_ADMIN_PASSWORD"]);

export function harnessEnv(base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (DROP.has(key) || DROP_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    env[key] = value;
  }
  return env;
}
