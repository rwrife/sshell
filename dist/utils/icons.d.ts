/**
 * Build a spec-compliant macOS `.icns` icon container using PNG-encoded icon
 * chunks (`ic07` 128px, `ic08` 256px, `ic09` 512px) — zero external tools
 * required and works cross-platform.
 */
export declare function generateAppIconIcns(): Uint8Array;
/**
 * Build a spec-compliant Windows `.ico` icon file embedding multi-resolution
 * PNG images (32px, 64px, 128px, 256px) — supported natively by Windows 7–11.
 */
export declare function generateAppIconIco(): Uint8Array;
