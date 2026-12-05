import type { FsChange } from "./overlay-fs.js";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
} as const;

export interface FormatOptions {
  color?: boolean;
  contextLines?: number;
}

function shouldColor(options?: FormatOptions): boolean {
  if (options?.color !== undefined) return options.color;
  if (process.env.NO_COLOR !== undefined) return false;
  return Boolean(process.stdout.isTTY);
}

function paint(text: string, code: string, color: boolean): string {
  return color ? `${code}${text}${ANSI.reset}` : text;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Heuristic check matching git's approach: a buffer is treated as binary if
 * the first 8 KiB contains a NUL byte or cannot be decoded as valid UTF-8.
 */
export function isBinaryBuffer(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) return true;
  }
  try {
    utf8Decoder.decode(bytes);
    return false;
  } catch {
    return true;
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

interface DiffOp {
  type: "equal" | "delete" | "insert";
  line: string;
}

/**
 * Compute line-level diff operations using LCS dynamic programming with a
 * prefix/suffix trim optimization and fallback for very large files.
 */
function diffLines(oldLines: string[], newLines: string[]): DiffOp[] {
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "equal", line: oldLines[i] });
  }

  const m = midOld.length;
  const n = midNew.length;

  if (m === 0) {
    for (const line of midNew) ops.push({ type: "insert", line });
  } else if (n === 0) {
    for (const line of midOld) ops.push({ type: "delete", line });
  } else if (m * n > 2_000_000) {
    // Fallback for very large changed regions to keep memory/CPU bounded
    for (const line of midOld) ops.push({ type: "delete", line });
    for (const line of midNew) ops.push({ type: "insert", line });
  } else {
    // Classic LCS table stored in flat Int32Array for low memory overhead
    const width = n + 1;
    const dp = new Int32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i--) {
      const row = i * width;
      const nextRow = (i + 1) * width;
      const oldLine = midOld[i];
      for (let j = n - 1; j >= 0; j--) {
        if (oldLine === midNew[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: "equal", line: midOld[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: "delete", line: midOld[i] });
        i++;
      } else {
        ops.push({ type: "insert", line: midNew[j] });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "delete", line: midOld[i++] });
    }
    while (j < n) {
      ops.push({ type: "insert", line: midNew[j++] });
    }
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
    ops.push({ type: "equal", line: oldLines[i] });
  }

  return ops;
}

/**
 * Format a unified diff between two text strings.
 */
export function computeUnifiedDiff(
  oldText: string,
  newText: string,
  oldLabel: string,
  newLabel: string,
  options?: FormatOptions,
): string {
  const color = shouldColor(options);
  const context = options?.contextLines ?? 3;
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const ops = diffLines(oldLines, newLines);

  // Locate changed op indices
  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type !== "equal") changedIndices.push(idx);
  }
  if (changedIndices.length === 0) return "";

  // Group into hunks with `context` surrounding lines
  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length - 1, idx + context);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      hunks.push({ start, end });
    }
  }

  // Precompute 1-based line numbers for each op
  const oldLineNum: number[] = new Array(ops.length);
  const newLineNum: number[] = new Array(ops.length);
  let curOld = 1;
  let curNew = 1;
  for (let idx = 0; idx < ops.length; idx++) {
    oldLineNum[idx] = curOld;
    newLineNum[idx] = curNew;
    if (ops[idx].type === "equal") {
      curOld++;
      curNew++;
    } else if (ops[idx].type === "delete") {
      curOld++;
    } else {
      curNew++;
    }
  }

  const out: string[] = [];
  out.push(paint(`--- ${oldLabel}`, ANSI.bold, color));
  out.push(paint(`+++ ${newLabel}`, ANSI.bold, color));

  for (const hunk of hunks) {
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];

    for (let idx = hunk.start; idx <= hunk.end; idx++) {
      const op = ops[idx];
      if (op.type === "equal") {
        oldCount++;
        newCount++;
        body.push(` ${op.line}`);
      } else if (op.type === "delete") {
        oldCount++;
        body.push(paint(`-${op.line}`, ANSI.red, color));
      } else {
        newCount++;
        body.push(paint(`+${op.line}`, ANSI.green, color));
      }
    }

    const oldStart = oldCount === 0 ? Math.max(0, oldLineNum[hunk.start] - 1) : oldLineNum[hunk.start];
    const newStart = newCount === 0 ? Math.max(0, newLineNum[hunk.start] - 1) : newLineNum[hunk.start];
    out.push(
      paint(
        `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
        ANSI.cyan,
        color,
      ),
    );
    out.push(...body);
  }

  return out.join("\n");
}

function formatMode(mode: number): string {
  return (mode & 0o777).toString(8).padStart(3, "0");
}

/**
 * Format the colorized change summary displayed on session exit.
 */
export function formatSummary(
  changes: FsChange[],
  options?: FormatOptions,
): string {
  if (changes.length === 0) {
    return "No changes made.";
  }

  const color = shouldColor(options);
  const lines: string[] = [paint("Session changes:", ANSI.bold, color)];

  for (const change of changes) {
    const suffix = change.entryKind === "dir" ? "/" : "";
    const linkInfo =
      change.entryKind === "symlink" && change.symlinkTarget
        ? ` -> ${change.symlinkTarget}`
        : "";
    const displayPath = `${change.path}${suffix}${linkInfo}`;

    if (change.kind === "added") {
      lines.push(paint(`  + ${displayPath} (added)`, ANSI.green, color));
    } else if (change.kind === "modified") {
      lines.push(paint(`  ~ ${displayPath} (modified)`, ANSI.yellow, color));
    } else {
      lines.push(paint(`  - ${displayPath} (deleted)`, ANSI.red, color));
    }
  }

  return lines.join("\n");
}

/**
 * Format unified diffs for all text changes (skipping binary file payloads
 * with a concise notice).
 */
export function formatChangesDiff(
  changes: FsChange[],
  options?: FormatOptions,
): string {
  const color = shouldColor(options);
  const blocks: string[] = [];

  for (const change of changes) {
    if (change.entryKind === "dir") {
      const label =
        change.kind === "added"
          ? `directory added: ${change.path}/`
          : change.kind === "deleted"
            ? `directory deleted: ${change.path}/`
            : `directory replaced ${change.previousEntryKind ?? "entry"}: ${change.path}/`;
      blocks.push(paint(label, ANSI.dim, color));
      continue;
    }

    if (change.entryKind === "symlink") {
      if (change.kind === "added") {
        blocks.push(
          paint(
            `symlink added: ${change.path} -> ${change.symlinkTarget ?? ""}`,
            ANSI.green,
            color,
          ),
        );
      } else if (change.kind === "deleted") {
        blocks.push(
          paint(
            `symlink deleted: ${change.path} -> ${change.originalSymlinkTarget ?? ""}`,
            ANSI.red,
            color,
          ),
        );
      } else {
        blocks.push(
          paint(
            `symlink modified: ${change.path}: ${change.originalSymlinkTarget ?? ""} -> ${change.symlinkTarget ?? ""}`,
            ANSI.yellow,
            color,
          ),
        );
      }
      continue;
    }

    // Regular file
    const oldBytes = change.originalContent ?? new Uint8Array(0);
    const newBytes = change.content ?? new Uint8Array(0);

    if (change.kind === "added") {
      if (isBinaryBuffer(newBytes)) {
        blocks.push(
          paint(
            `Binary file ${change.path} added (${newBytes.byteLength} bytes)`,
            ANSI.dim,
            color,
          ),
        );
      } else {
        const diff = computeUnifiedDiff(
          "",
          decodeUtf8(newBytes),
          "/dev/null",
          `b/${change.path}`,
          options,
        );
        blocks.push(diff || paint(`Empty file added: ${change.path}`, ANSI.green, color));
      }
      continue;
    }

    if (change.kind === "deleted") {
      if (isBinaryBuffer(oldBytes)) {
        blocks.push(
          paint(
            `Binary file ${change.path} deleted (${oldBytes.byteLength} bytes)`,
            ANSI.dim,
            color,
          ),
        );
      } else {
        const diff = computeUnifiedDiff(
          decodeUtf8(oldBytes),
          "",
          `a/${change.path}`,
          "/dev/null",
          options,
        );
        blocks.push(diff || paint(`Empty file deleted: ${change.path}`, ANSI.red, color));
      }
      continue;
    }

    // Modified file
    if (isBinaryBuffer(oldBytes) || isBinaryBuffer(newBytes)) {
      blocks.push(
        paint(
          `Binary files a/${change.path} and b/${change.path} differ`,
          ANSI.dim,
          color,
        ),
      );
      continue;
    }

    const diff = computeUnifiedDiff(
      decodeUtf8(oldBytes),
      decodeUtf8(newBytes),
      `a/${change.path}`,
      `b/${change.path}`,
      options,
    );

    const modeChanged =
      change.mode !== undefined &&
      change.originalMode !== undefined &&
      (change.mode & 0o777) !== (change.originalMode & 0o777);

    if (diff) {
      const modeHeader = modeChanged
        ? `${paint(`mode ${formatMode(change.originalMode!)} -> ${formatMode(change.mode!)}`, ANSI.dim, color)}\n`
        : "";
      blocks.push(`${modeHeader}${diff}`);
    } else if (modeChanged) {
      blocks.push(
        paint(
          `${change.path}: mode changed ${formatMode(change.originalMode!)} -> ${formatMode(change.mode!)}`,
          ANSI.yellow,
          color,
        ),
      );
    }
  }

  return blocks.join("\n\n");
}
