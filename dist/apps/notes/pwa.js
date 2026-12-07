import zlib from "node:zlib";
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let k = 0; k < 8; k++) {
            c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
    const out = new Uint8Array(4 + 4 + data.length + 4);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++)
        out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    const crc = crc32(out.subarray(4, 8 + data.length));
    view.setUint32(8 + data.length, crc, false);
    return out;
}
/**
 * Generate a crisp, zero-dependency RGBA PNG app icon (rounded indigo-to-violet
 * gradient badge with a clean geometric "S" glyph) for PWA manifests & macOS/Windows icons.
 */
export function generateAppIconPng(size) {
    const raw = new Uint8Array(size * (1 + size * 4));
    const radius = size * 0.22;
    for (let y = 0; y < size; y++) {
        const rowStart = y * (1 + size * 4);
        raw[rowStart] = 0; // filter: None
        for (let x = 0; x < size; x++) {
            const px = rowStart + 1 + x * 4;
            const nx = (x + 0.5) / size;
            const ny = (y + 0.5) / size;
            // Signed distance to rounded square
            const cx = Math.max(radius, Math.min(size - radius, x + 0.5));
            const cy = Math.max(radius, Math.min(size - radius, y + 0.5));
            const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - radius;
            if (dist > 0.75) {
                raw[px] = 0;
                raw[px + 1] = 0;
                raw[px + 2] = 0;
                raw[px + 3] = 0;
                continue;
            }
            const edgeAlpha = dist <= -0.75 ? 1 : Math.max(0, Math.min(1, 0.5 - dist / 1.5));
            // Diagonal indigo (#5f82ff) -> violet (#8f5cff) gradient
            const t = (nx + ny) * 0.5;
            let r = Math.round(95 + (143 - 95) * t);
            let g = Math.round(130 + (92 - 130) * t);
            let b = Math.round(255 + (255 - 255) * t);
            // Draw a crisp stylized "S" / notebook mark in the center
            const inTopBar = ny >= 0.26 && ny <= 0.35 && nx >= 0.30 && nx <= 0.70;
            const inMidBar = ny >= 0.455 && ny <= 0.545 && nx >= 0.30 && nx <= 0.70;
            const inBotBar = ny >= 0.65 && ny <= 0.74 && nx >= 0.30 && nx <= 0.70;
            const inLeftStem = nx >= 0.30 && nx <= 0.40 && ny >= 0.26 && ny <= 0.545;
            const inRightStem = nx >= 0.60 && nx <= 0.70 && ny >= 0.455 && ny <= 0.74;
            if (inTopBar || inMidBar || inBotBar || inLeftStem || inRightStem) {
                r = 255;
                g = 255;
                b = 255;
            }
            raw[px] = r;
            raw[px + 1] = g;
            raw[px + 2] = b;
            raw[px + 3] = Math.round(edgeAlpha * 255);
        }
    }
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, size, false);
    ihdrView.setUint32(4, size, false);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace
    const idat = zlib.deflateSync(raw, { level: 6 });
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const c1 = pngChunk("IHDR", ihdr);
    const c2 = pngChunk("IDAT", idat);
    const c3 = pngChunk("IEND", new Uint8Array(0));
    const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
    let off = 0;
    for (const part of [sig, c1, c2, c3]) {
        out.set(part, off);
        off += part.length;
    }
    return out;
}
export const NOTES_APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#5f82ff"/>
      <stop offset="100%" stop-color="#8f5cff"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#g)"/>
  <path fill="#ffffff" d="M154 134h204v46H204v52h154v146H154v-46h154v-54H154z"/>
</svg>
`;
export const NOTES_PWA_MANIFEST = JSON.stringify({
    name: "SShell Notes",
    short_name: "SShell Notes",
    description: "Sandboxed Note Taker running inside an isolated offline Linux WebAssembly VM with Copy-on-Write host protection.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    display_override: ["window-controls-overlay", "standalone"],
    background_color: "#0f1117",
    theme_color: "#0f1117",
    icons: [
        {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
        },
        {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
        },
        {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
        },
    ],
}, null, 2);
/**
 * Minimal PWA Service Worker enabling native OS installation ("Install App" in
 * Chrome/Edge and Dock installation on macOS) while always fetching live note
 * and sandbox control endpoints directly from the local VM/host.
 */
export const NOTES_PWA_SW_JS = `self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Pass all requests straight through to the live local VM & host control plane
  event.respondWith(fetch(event.request));
});
`;
//# sourceMappingURL=pwa.js.map