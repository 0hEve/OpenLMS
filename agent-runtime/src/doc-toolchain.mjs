// The document toolchain a faculty shell gets: openlms-doc and openlms-materials
// (faculty/toolchain in the repo) plus what `script/openlms/setup toolchain`
// installs under OPENLMS_HOME/toolchain (the offline TeX cache and a Python with
// numpy, scipy, sympy and matplotlib). Both are mounted read only, so one course
// cannot change the packages another compiles with.
import fs from "node:fs";
import path from "node:path";

import { canonicalPath, isInside } from "./sandbox.mjs";

/** Folders a sandboxed shell reads to run the document tools. Missing or too-broad ones are skipped. */
export function docToolchainRoots(config) {
  const openlmsHome = config.openlmsHome && canonicalPath(config.openlmsHome);
  const faculty = config.facultyRoot && canonicalPath(config.facultyRoot);
  return [config.toolchainDir, config.toolchainHome]
    .filter((dir) => dir && fs.existsSync(dir))
    .map((dir) => canonicalPath(dir))
    // Never the install itself or anything holding course workspaces.
    .filter((dir) => !(openlmsHome && isInside(openlmsHome, dir)) && !(faculty && (isInside(faculty, dir) || isInside(dir, faculty))));
}

/** Environment shared by every run: the tools first on PATH and the read-only TeX cache. */
export function withDocToolchain(env, config) {
  if (!config.toolchainDir || !config.toolchainHome) return env;
  const python = path.join(config.toolchainHome, "py", "bin");
  const bins = [
    path.join(config.toolchainDir, "bin"),
    ...(fs.existsSync(python) ? [python] : []),
    // The tools are Node scripts; make sure `node` resolves to the runtime's own.
    ...(config.nodeBinary ? [path.dirname(config.nodeBinary)] : []),
  ];
  return {
    ...env,
    PATH: [...bins, ...(env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(":")].filter((d, i, all) => d && all.indexOf(d) === i).join(":"),
    TECTONIC_CACHE_DIR: path.join(config.toolchainHome, "tectonic"),
  };
}

/**
 * Per-run caches (matplotlib, fontconfig) inside the course's own workspace. The
 * shared temp folder would let one course plant a matplotlibrc another loads.
 */
export function workspaceCacheEnv(policy) {
  const cache = path.join(policy.workspace, ".cache");
  return { MPLCONFIGDIR: path.join(cache, "matplotlib"), XDG_CACHE_HOME: cache };
}
