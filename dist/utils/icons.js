import { generateAppIconPng } from "../apps/notes/pwa.js";
/**
 * Build a spec-compliant macOS `.icns` icon container using PNG-encoded icon
 * chunks (`ic07` 128px, `ic08` 256px, `ic09` 512px) — zero external tools
 * required and works cross-platform.
 */
export function generateAppIconIcns() {
    const specs = [
        { type: "ic07", size: 128 },
        { type: "ic08", size: 256 },
        { type: "ic09", size: 512 },
    ];
    const chunks = [];
    let bodyLength = 0;
    for (const spec of specs) {
        const png = generateAppIconPng(spec.size);
        const chunkLen = 8 + png.byteLength;
        const chunk = new Uint8Array(chunkLen);
        const view = new DataView(chunk.buffer);
        for (let i = 0; i < 4; i++)
            chunk[i] = spec.type.charCodeAt(i);
        view.setUint32(4, chunkLen, false);
        chunk.set(png, 8);
        chunks.push(chunk);
        bodyLength += chunkLen;
    }
    const totalLen = 8 + bodyLength;
    const out = new Uint8Array(totalLen);
    const headerView = new DataView(out.buffer);
    out[0] = "i".charCodeAt(0);
    out[1] = "c".charCodeAt(0);
    out[2] = "n".charCodeAt(0);
    out[3] = "s".charCodeAt(0);
    headerView.setUint32(4, totalLen, false);
    let offset = 8;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}
/**
 * Build a spec-compliant Windows `.ico` icon file embedding multi-resolution
 * PNG images (32px, 64px, 128px, 256px) — supported natively by Windows 7–11.
 */
export function generateAppIconIco() {
    const sizes = [32, 64, 128, 256];
    const images = sizes.map((size) => ({
        size,
        png: generateAppIconPng(size),
    }));
    const headerSize = 6;
    const dirEntrySize = 16;
    const dirTotal = headerSize + images.length * dirEntrySize;
    const dataTotal = images.reduce((acc, img) => acc + img.png.byteLength, 0);
    const out = new Uint8Array(dirTotal + dataTotal);
    const view = new DataView(out.buffer);
    // ICONDIR header
    view.setUint16(0, 0, true); // reserved
    view.setUint16(2, 1, true); // type = 1 (ICO)
    view.setUint16(4, images.length, true); // count
    let dataOffset = dirTotal;
    for (let i = 0; i < images.length; i++) {
        const { size, png } = images[i];
        const entryOffset = headerSize + i * dirEntrySize;
        out[entryOffset + 0] = size >= 256 ? 0 : size; // width (0 means 256)
        out[entryOffset + 1] = size >= 256 ? 0 : size; // height (0 means 256)
        out[entryOffset + 2] = 0; // palette colors
        out[entryOffset + 3] = 0; // reserved
        view.setUint16(entryOffset + 4, 1, true); // color planes
        view.setUint16(entryOffset + 6, 32, true); // bits per pixel
        view.setUint32(entryOffset + 8, png.byteLength, true); // bytes in image
        view.setUint32(entryOffset + 12, dataOffset, true); // offset to image data
        out.set(png, dataOffset);
        dataOffset += png.byteLength;
    }
    return out;
}
//# sourceMappingURL=icons.js.map