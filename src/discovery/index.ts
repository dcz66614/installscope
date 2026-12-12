// P044-T004: workspace / project discovery (PROJECT_BOOK.md §10.2).
//
// Read-only, ancestor-chain-only discovery for the resolver layer
// (T005–T007). Nothing here executes anything, writes anything, or
// reads source files, credentials, `.env` files, SSH keys or the full
// PATH. Every function returns structured UNKNOWN signals
// (`DiscoveryUnknown`) instead of throwing or guessing.

export {
  canonicalizeCwd,
  ancestorChain,
  relativePosix,
  isInsideRoot,
  markerKind,
  readRegularFile,
  isRealDirectory,
  resolveLink,
  canonicalDir,
  unsupportedGlobReason,
  matchWorkspacePattern,
  globStaticPrefix,
  listWorkspaceMembers,
  type DiscoveryUnknown,
  type DiscoveryReason,
  type MemberListing,
  type MarkerKind,
} from "./common.js";
export {
  NPMRC_WHITELISTED_KEYS,
  parseNpmrcText,
  readNpmrcChain,
  resolvePnpmGlobalDirs,
  resolveUvEnvironment,
  homeFromSnapshot,
  type EnvironmentSnapshot,
  type NpmrcReadResult,
  type PnpmGlobalDirs,
  type UvEnvironment,
} from "./config.js";
export {
  discoverNodeWorkspace,
  type NodeWorkspaceDiscovery,
  type NodePackageMember,
  type PnpmLayoutKey,
  type DiscoverNodeWorkspaceOptions,
} from "./nodeWorkspace.js";
export {
  discoverPythonProject,
  parsePyprojectToml,
  scanPnpmPythonIntegration,
  type PythonProjectDiscovery,
  type PythonProjectMember,
  type DiscoverPythonProjectOptions,
  type PnpmPythonIntegration,
} from "./pythonProject.js";
