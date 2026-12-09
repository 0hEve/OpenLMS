export {
  DEFAULT_OPENLMS_HOME,
  DEFAULT_SENSITIVE_DENY_SEGMENTS,
  PermissionBroker,
  SandboxViolationError,
  assertPathAccess,
  createCourseSandboxPolicy,
  createDeanSandboxPolicy,
  evaluatePathAccess,
  isPathWithin,
  resolveCanonicalPath,
} from "./sandbox.mjs";

export {
  DEFAULT_MCP_BINARY,
  ensureStudentWorkspace,
  listCourseWorkspaces,
  listDepartments,
  loadCourseWorkspace,
  normalizeDepartment,
  normalizeWeeklyAvailability,
  openBuildTasks,
  provisionCourseWorkspace,
  provisionDepartment,
  provisionFacultyRoot,
  registerArtifactSource,
  resolveFacultyRoot,
  sanitizeId,
  slugify,
  updateCourseMetadata,
} from "./workspace.mjs";

export {
  DEFAULT_SKILLS_ROOT,
  formatSkillsIndex,
  listFacultySkills,
  parseSkillFrontmatter,
} from "./skills.mjs";

export {
  MAX_MEMORY_BYTES,
  MAX_MEMORY_LINES,
  MEMORY_DIRNAME,
  appendStudentJournal,
  archiveStudentJournals,
  commitMemorySnapshot,
  enforceMemoryCap,
  listStudentJournals,
  memoryStatus,
  newestMarkdownChange,
  readWorkingMemoryBundle,
  writeTranscript,
} from "./memory.mjs";

export { buildRepairPrompt, lostFacts, memoryFacts, memoryText } from "./fact-check.mjs";

export {
  DEFAULT_DREAM_HOUR,
  dreamSlot,
  DreamEngine,
  buildCourseDreamPrompt,
  buildDeanDreamPrompt,
  evaluateCourseDreamDue,
  evaluateDeanDreamDue,
  evaluateDreamDue,
  memoryConventions,
} from "./dreaming.mjs";

export {
  ClaudeCodeProviderAdapter,
  CodexAppServerProviderAdapter,
  MockProviderAdapter,
  RuntimeProviderAdapter,
  createProviderAdapter,
} from "./providers.mjs";

export {
  CourseBot,
  FacultyOrchestrator,
  evaluateBufferStatus,
} from "./orchestrator.mjs";
