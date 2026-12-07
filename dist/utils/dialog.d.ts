/**
 * Open the host OS's native folder picker dialog (macOS Finder, Windows
 * FolderBrowserDialog, or Linux zenity/kdialog). Returns the selected absolute
 * directory path, or `null` if cancelled or unavailable.
 */
export declare function pickHostFolder(promptText?: string, initialDir?: string): Promise<string | null>;
