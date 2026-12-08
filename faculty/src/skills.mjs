import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SKILLS_ROOT = path.resolve(__dirname, "../skills");

/**
 * Parse flat key: value YAML frontmatter from a faculty skill markdown file.
 */
export function parseSkillFrontmatter(markdown) {
  const match = String(markdown || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const rawVal = kv[2].trim().replace(/^["']|["']$/g, "");
    if (key === "audience") {
      meta.audience = rawVal
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    } else {
      meta[key] = rawVal;
    }
  }
  return meta;
}

/**
 * List faculty skills available to a given audience ("dean" | "course" | "all").
 * Returns { name, description, audience, filePath } entries sorted by name.
 */
export function listFacultySkills({ skillsRoot = DEFAULT_SKILLS_ROOT, audience = null } = {}) {
  if (!skillsRoot || !fs.existsSync(skillsRoot)) return [];
  const skills = [];
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(skillsRoot, entry.name);
    const content = fs.readFileSync(filePath, "utf8");
    const meta = parseSkillFrontmatter(content);
    const audiences = Array.isArray(meta.audience) && meta.audience.length ? meta.audience : ["dean", "course"];
    if (audience && audience !== "all" && !audiences.includes(audience)) continue;
    skills.push({
      name: meta.name || path.basename(entry.name, ".md"),
      description: meta.description || "",
      audience: audiences,
      filePath,
    });
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Render a compact read-only skill index for inclusion in an agent's system prompt.
 */
export function formatSkillsIndex(skills) {
  if (!skills || skills.length === 0) return "";
  const lines = [
    "Faculty playbooks (read-only files; read the matching playbook before running a workflow):",
    ...skills.map((s) => `- **${s.name}**: ${s.description} (${s.filePath})`),
  ];
  return lines.join("\n");
}
