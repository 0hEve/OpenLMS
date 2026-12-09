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
    const key = kv[1].trim();
    meta[key] = key === "audience" ? val.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : key === "inline" ? val.toLowerCase() === "true" : val;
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
      const markdown = fs.readFileSync(filePath, "utf8");
      const meta = parseSkillFrontmatter(markdown);
      return {
        name: meta.name || path.basename(e.name, ".md"),
        description: meta.description || "",
        audience: Array.isArray(meta.audience) && meta.audience.length ? meta.audience : ["dean", "course"],
        inline: meta.inline === true,
        body: meta.inline === true ? stripFrontmatter(markdown) : null,
        filePath,
      };
    })
    .filter((s) => !audience || audience === "all" || s.audience.includes(audience))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const stripFrontmatter = (markdown) => String(markdown || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();

/**
 * Playbooks for the system prompt. Most are indexed by path for the agent to
 * read when it runs that workflow. A playbook marked `inline: true` (a quality
 * bar, not a procedure) goes in whole, because an agent that feels confident
 * skips optional reads. Pass `inline: false` for runs that do no authoring,
 * such as consultations, to index those too.
 */
export function formatSkillsIndex(skills, { inline = true } = {}) {
  if (!skills?.length) return "";
  const full = inline ? skills.filter((s) => s.inline && s.body) : [];
  const indexed = skills.filter((s) => !full.includes(s));
  return [
    ...full.map((s) => s.body),
    indexed.length
      ? ["Faculty playbooks (read-only; read before running a workflow):", ...indexed.map((s) => `- **${s.name}**: ${s.description} (${s.filePath})`)].join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
