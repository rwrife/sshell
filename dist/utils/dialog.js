import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
function execFileText(cmd, args) {
    return new Promise((resolve) => {
        execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => {
            if (err) {
                resolve({ ok: false, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
            }
            else {
                resolve({ ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
            }
        });
    });
}
/**
 * Open the host OS's native folder picker dialog (macOS Finder, Windows
 * FolderBrowserDialog, or Linux zenity/kdialog). Returns the selected absolute
 * directory path, or `null` if cancelled or unavailable.
 */
export async function pickHostFolder(promptText = "Choose a folder for SShell Notes", initialDir) {
    if (process.platform === "darwin") {
        const safePrompt = promptText.replace(/["\\]/g, "");
        const defaultLoc = initialDir && fs.existsSync(initialDir)
            ? ` default location POSIX file ${JSON.stringify(path.resolve(initialDir))}`
            : "";
        const script = `POSIX path of (choose folder with prompt "${safePrompt}"${defaultLoc})`;
        const res = await execFileText("/usr/bin/osascript", ["-e", script]);
        if (!res.ok)
            return null;
        const chosen = res.stdout.trim();
        return chosen ? path.resolve(chosen) : null;
    }
    if (process.platform === "win32") {
        const safeDesc = promptText.replace(/'/g, "''");
        const initLine = initialDir && fs.existsSync(initialDir)
            ? `$d.SelectedPath = '${path.resolve(initialDir).replace(/'/g, "''")}';`
            : "";
        const ps = [
            "Add-Type -AssemblyName System.Windows.Forms;",
            "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
            `$d.Description = '${safeDesc}';`,
            "$d.ShowNewFolderButton = $true;",
            initLine,
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
        ].join(" ");
        const res = await execFileText("powershell", [
            "-NoProfile",
            "-NonInteractive",
            "-Sta",
            "-Command",
            ps,
        ]);
        if (!res.ok)
            return null;
        const chosen = res.stdout.trim();
        return chosen ? path.resolve(chosen) : null;
    }
    // Linux: try zenity, then kdialog
    const zenity = await execFileText("zenity", [
        "--file-selection",
        "--directory",
        `--title=${promptText}`,
        ...(initialDir ? [`--filename=${path.resolve(initialDir)}/`] : []),
    ]);
    if (zenity.ok && zenity.stdout.trim()) {
        return path.resolve(zenity.stdout.trim());
    }
    const kdialog = await execFileText("kdialog", [
        "--getexistingdirectory",
        initialDir ? path.resolve(initialDir) : ".",
        "--title",
        promptText,
    ]);
    if (kdialog.ok && kdialog.stdout.trim()) {
        return path.resolve(kdialog.stdout.trim());
    }
    return null;
}
//# sourceMappingURL=dialog.js.map