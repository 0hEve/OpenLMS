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
  loadCourseWorkspace,
  normalizeWeeklyAvailability,
  provisionCourseWorkspace,
  provisionFacultyRoot,
  registerArtifactSource,
  resolveFacultyRoot,
  sanitizeId,
  slugify,
  updateCourseMetadata,
} from "./workspace.mjs";

export {
  MAX_MEMORY_BYTES,
  MAX_MEMORY_LINES,
  appendStudentJournal,
  commitMemorySnapshot,
  enforceMemoryCap,
  listStudentJournals,
  readWorkingMemoryBundle,
  writeTranscript,
} from "./memory.mjs";

export {
  DreamEngine,
  buildClassDreamPrompt,
  buildDeanCrossCheckPrompt,
  buildStudentDreamPrompt,
  evaluateDreamTrigger,
} from "./dreaming.mjs";

export {
  ClaudeCodeProviderAdapter,
  CodexAppServerProviderAdapter,
  MockProviderAdapter,
  createProviderAdapter,
} from "./providers.mjs";

export {
  CourseBot,
  FacultyOrchestrator,
  evaluateBufferStatus,
} from "./orchestrator.mjs";
