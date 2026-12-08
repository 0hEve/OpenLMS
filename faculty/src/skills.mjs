import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SKILLS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills");

export function parseSkillFrontmatter(markdown) {
  const match = String(markdown || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (!kv) continue;
    const val = kv[2].trim().replace(/^["']|["']$/g, "");
    meta[kv[1].trim()] = kv[1].trim() === "audience" ? val.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : val;
  }
  return meta;
}

export function listFacultySkills({ skillsRoot = DEFAULT_SKILLS_ROOT, audience = null } = {}) {
  if (!skillsRoot || !fs.existsSync(skillsRoot)) return [];
  return fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => {
      const filePath = path.join(skillsRoot, e.name);
      const meta = parseSkillFrontmatter(fs.readFileSync(filePath, "utf8"));
      return {
        name: meta.name || path.basename(e.name, ".md"),
        description: meta.description || "",
        audience: Array.isArray(meta.audience) && meta.audience.length ? meta.audience : ["dean", "course"],
        filePath,
      };
    })
    .filter((s) => !audience || audience === "all" || s.audience.includes(audience))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const formatSkillsIndex = (skills) =>
  skills?.length
    ? ["Faculty playbooks (read-only; read before running a workflow):", ...skills.map((s) => `- **${s.name}**: ${s.description} (${s.filePath})`)].join("\n")
    : "";
