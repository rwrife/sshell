import { type DesktopAppOptions, type RunningDesktopApp } from "../desktop.js";
export type ExplorerAppOptions = DesktopAppOptions;
export type RunningExplorerApp = RunningDesktopApp;
export declare const DEFAULT_EXPLORER_HOST_PORT = 4322;
export declare function ensureDefaultExplorerDir(): Promise<string>;
export declare function startExplorerApp(options: ExplorerAppOptions, onShutdownRequested?: () => void): Promise<RunningExplorerApp>;
export declare function runExplorerAppCli(options: ExplorerAppOptions): Promise<number>;
