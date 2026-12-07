/**
 * Public SDK for building isolated, native-feeling applications on top of sshell.
 */
export { forwardPort, parseForwardSpec, } from "./backend/forward.js";
export { createNetDevice, DEFAULT_VM_CPUS, DEFAULT_VM_MEMORY_MIB, MAX_VM_CPUS, MAX_VM_MEMORY_MIB, MIN_VM_MEMORY_MIB, parseCpuCount, parseMemoryMiB, resolveNetworkMode, SandboxSession, } from "./backend/session.js";
export { cidrContains, createManagedBackend, HOST_GATEWAY_IP, isPublicIPv4, NetworkConfigError, NetworkGroup, NetworkPolicy, parseNetworkConfig, SERVICE_SUBNET, } from "./network/index.js";
export { startSessionWithPresets, UnkernelBackend, } from "./backend/unkernel.js";
export { atomicWriteFile, commitChanges, commitOverlay, ConflictError, SecurityError, validateSymlinkTarget, validateTargetPath, } from "./fs/commit.js";
export { computeUnifiedDiff, formatChangesDiff, formatSummary, isBinaryBuffer, } from "./fs/diff.js";
export { DEFAULT_MAX_UPPER_BYTES, OverlayFs, } from "./fs/overlay-fs.js";
export { forwardMcpToLiveSession, handleMcpMessage, MCP_TOOLS, runMcpBridge, runMcpServer, } from "./control/mcp.js";
export { startControlServer, } from "./control/server.js";
export { clearActiveSession, getSessionFilePath, readActiveSession, writeActiveSession, } from "./control/session-file.js";
export { applyPresetsToSession, findPreset, formatPresetsList, LAUNCH_PRESETS, mergePresetConfigs, resolvePresets, } from "./presets/index.js";
export { clearLayerCache, defaultLayerCacheDir, formatBytes, formatLayerCacheList, listCachedLayers, planPresetLayers, resolveOrBuildPresetLayer, } from "./presets/layer-cache.js";
export { installDesktopApp, installNotesDesktopApp, resolveSshellLauncherCommand, runPlatformSetup, uninstallDesktopApp, uninstallNotesDesktopApp, } from "./setup/install.js";
export { pickHostFolder } from "./utils/dialog.js";
export { generateAppIconIcns, generateAppIconIco } from "./utils/icons.js";
export { openNativeAppWindow, } from "./utils/launcher.js";
export { GUEST_WORK_DIR, guestPathToRelative, normalizeGuestPath, resolveHostPath, stripWorkPrefix, } from "./utils/paths.js";
export { DEFAULT_NOTES_HOST_PORT, ensureDefaultNotesDir, NOTES_GUEST_PORT, runNotesAppCli, startNotesApp, } from "./apps/notes/index.js";
export { ensureDefaultExplorerDir, startExplorerApp, runExplorerAppCli, DEFAULT_EXPLORER_HOST_PORT, } from "./apps/explorer/index.js";
export { installExplorerDesktopApp, uninstallExplorerDesktopApp, } from "./setup/install.js";
//# sourceMappingURL=index.js.map