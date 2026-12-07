import { type DesktopAppOptions, type RunningDesktopApp } from "../desktop.js";
export declare const NOTES_GUEST_PORT = 8080;
export declare const DEFAULT_NOTES_HOST_PORT = 4321;
export type NotesAppOptions = DesktopAppOptions;
export type RunningNotesApp = RunningDesktopApp;
export declare function ensureDefaultNotesDir(): Promise<string>;
export declare function startNotesApp(options: NotesAppOptions, onShutdownRequested?: () => void): Promise<RunningNotesApp>;
export declare function runNotesAppCli(options: NotesAppOptions): Promise<number>;
