import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const outFile = path.resolve("dist/bundle.cjs");
fs.mkdirSync(path.dirname(outFile), { recursive: true });

await esbuild.build({
  entryPoints: ["src/cli.ts"],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  // Shim import.meta.url in CJS so unkernel's top-level URL() expressions work
  // seamlessly in both bundled CJS and Node.js Single Executable Applications.
  define: {
    "import.meta.url": "__sshell_import_meta_url",
  },
  banner: {
    js: [
      "const __sshell_import_meta_url = require('node:url').pathToFileURL(typeof __filename === 'string' ? __filename : process.execPath).href;",
    ].join("\n"),
  },
  logLevel: "info",
});

// Strip duplicate shebang if present after banner and place single shebang at top
const raw = fs.readFileSync(outFile, "utf8").replace(/^#!.*\r?\n/gm, "");
fs.writeFileSync(outFile, `#!/usr/bin/env node\n${raw}`, "utf8");
if (process.platform !== "win32") {
  fs.chmodSync(outFile, 0o755);
}

console.log(`Bundled SEA entry: ${outFile}`);
