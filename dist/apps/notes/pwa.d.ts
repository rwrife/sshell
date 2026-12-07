/**
 * Generate a crisp, zero-dependency RGBA PNG app icon (rounded indigo-to-violet
 * gradient badge with a clean geometric "S" glyph) for PWA manifests & macOS/Windows icons.
 */
export declare function generateAppIconPng(size: number): Uint8Array;
export declare const NOTES_APP_ICON_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\">\n  <defs>\n    <linearGradient id=\"g\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\">\n      <stop offset=\"0%\" stop-color=\"#5f82ff\"/>\n      <stop offset=\"100%\" stop-color=\"#8f5cff\"/>\n    </linearGradient>\n  </defs>\n  <rect width=\"512\" height=\"512\" rx=\"112\" fill=\"url(#g)\"/>\n  <path fill=\"#ffffff\" d=\"M154 134h204v46H204v52h154v146H154v-46h154v-54H154z\"/>\n</svg>\n";
export declare const NOTES_PWA_MANIFEST: string;
/**
 * Minimal PWA Service Worker enabling native OS installation ("Install App" in
 * Chrome/Edge and Dock installation on macOS) while always fetching live note
 * and sandbox control endpoints directly from the local VM/host.
 */
export declare const NOTES_PWA_SW_JS = "self.addEventListener(\"install\", (event) => {\n  self.skipWaiting();\n});\n\nself.addEventListener(\"activate\", (event) => {\n  event.waitUntil(self.clients.claim());\n});\n\nself.addEventListener(\"fetch\", (event) => {\n  // Pass all requests straight through to the live local VM & host control plane\n  event.respondWith(fetch(event.request));\n});\n";
