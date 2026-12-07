/**
 * Public SDK for building isolated, native-feeling applications on top of sshell.
 */
export {
  forwardPort,
  parseForwardSpec,
  type ForwardSpec,
  type PortForward,
} from "./backend/forward.js";
export {
  createNetDevice,
  DEFAULT_VM_CPUS,
  DEFAULT_VM_MEMORY_MIB,
  MAX_VM_CPUS,
  MAX_VM_MEMORY_MIB,
  MIN_VM_MEMORY_MIB,
  parseCpuCount,
  parseMemoryMiB,
  resolveNetworkMode,
  SandboxSession,
  type ExtraMount,
  type SandboxSessionOptions,
} from "./backend/session.js";
export type {
  DistroName,
  NetworkMode,
  SandboxBackend,
  SandboxOptions,
} from "./backend/types.js";
export {
  cidrContains,
  createManagedBackend,
  HOST_GATEWAY_IP,
  isPublicIPv4,
  NetworkConfigError,
  NetworkGroup,
  NetworkPolicy,
  parseNetworkConfig,
  SERVICE_SUBNET,
  type AccessPolicy,
  type ConnectionRule,
  type Decision,
  type Destination,
  type EgressMode,
  type EgressRule,
  type FlowEvent,
  type IngressRule,
  type ManagedBackendOptions,
  type NetworkConfig,
  type NetworkDef,
  type NetworkGroupOptions,
  type PublishSpec,
  type RunningService,
  type ServiceDef,
} from "./network/index.js";
export {
  startSessionWithPresets,
  UnkernelBackend,
  type StartWithPresetsOptions,
} from "./backend/unkernel.js";

export {
  atomicWriteFile,
  commitChanges,
  commitOverlay,
  ConflictError,
  SecurityError,
  validateSymlinkTarget,
  validateTargetPath,
  type CommitOptions,
  type CommitResult,
} from "./fs/commit.js";
export {
  computeUnifiedDiff,
  formatChangesDiff,
  formatSummary,
  isBinaryBuffer,
  type FormatOptions,
} from "./fs/diff.js";
export {
  DEFAULT_MAX_UPPER_BYTES,
  OverlayFs,
  type FsChange,
  type FsChangeKind,
  type HostConflict,
  type OverlayChangeEvent,
  type OverlayEventType,
  type OverlayFsOptions,
  type OverlayFsStats,
} from "./fs/overlay-fs.js";

export {
  forwardMcpToLiveSession,
  handleMcpMessage,
  MCP_TOOLS,
  runMcpBridge,
  runMcpServer,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpBridgeOptions,
} from "./control/mcp.js";
export {
  startControlServer,
  type ControlServer,
  type ControlServerOptions,
} from "./control/server.js";
export {
  clearActiveSession,
  getSessionFilePath,
  readActiveSession,
  writeActiveSession,
  type ActiveSessionRecord,
} from "./control/session-file.js";

export {
  applyPresetsToSession,
  findPreset,
  formatPresetsList,
  LAUNCH_PRESETS,
  mergePresetConfigs,
  resolvePresets,
  type LaunchPreset,
  type MergedPresetConfig,
  type PresetSetupStep,
} from "./presets/index.js";
export {
  clearLayerCache,
  defaultLayerCacheDir,
  formatBytes,
  formatLayerCacheList,
  listCachedLayers,
  planPresetLayers,
  resolveOrBuildPresetLayer,
  type CachedLayerInfo,
  type LayerMetadata,
  type PlanLayersOptions,
  type PlannedLayer,
  type ResolvedPresetLayer,
  type ResolvePresetLayerOptions,
} from "./presets/layer-cache.js";

export {
  installDesktopApp,
  installNotesDesktopApp,
  resolveSshellLauncherCommand,
  runPlatformSetup,
  uninstallDesktopApp,
  uninstallNotesDesktopApp,
  type DesktopAppSpec,
  type NotesInstallOptions,
  type NotesInstallResult,
  type PlatformSetupOptions,
  type PlatformSetupResult,
} from "./setup/install.js";

export { pickHostFolder } from "./utils/dialog.js";
export { generateAppIconIcns, generateAppIconIco } from "./utils/icons.js";
export {
  openNativeAppWindow,
  type LaunchOptions,
  type LaunchResult,
} from "./utils/launcher.js";
export {
  GUEST_WORK_DIR,
  guestPathToRelative,
  normalizeGuestPath,
  resolveHostPath,
  stripWorkPrefix,
} from "./utils/paths.js";

export {
  DEFAULT_NOTES_HOST_PORT,
  ensureDefaultNotesDir,
  NOTES_GUEST_PORT,
  runNotesAppCli,
  startNotesApp,
  type NotesAppOptions,
  type RunningNotesApp,
} from "./apps/notes/index.js";
export {
  ensureDefaultExplorerDir,
  startExplorerApp,
  runExplorerAppCli,
  type ExplorerAppOptions,
  type RunningExplorerApp,
  DEFAULT_EXPLORER_HOST_PORT,
} from "./apps/explorer/index.js";
export {
  installExplorerDesktopApp,
  uninstallExplorerDesktopApp,
  type ExplorerInstallOptions,
  type ExplorerInstallResult,
} from "./setup/install.js";
