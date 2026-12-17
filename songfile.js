// A song's file (.stagerig-song) in the browser: a zip with song.json and the
// charts in charts/. The library keeps the song and each chart apart, so the
// page puts the file together for a download and takes it apart for a share.

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** files: [{ name, bytes }] → a zip of them, stored as they are. */
export function makeZip(files) {
  const parts = [], directory = [];
  let at = 0;
  for (const { name, bytes } of files) {
    const n = new TextEncoder().encode(name);
    const crc = crc32(bytes);
    const common = (view, o) => {             // what the two headers have alike, from "version needed" on
      view.setUint16(o, 20, true); view.setUint16(o + 2, 0x0800, true);      // the name is UTF-8
      view.setUint16(o + 4, 0, true); view.setUint32(o + 6, 0x00210000, true);      // stored; 1 January 1980
      view.setUint32(o + 10, crc, true); view.setUint32(o + 14, bytes.length, true); view.setUint32(o + 18, bytes.length, true);
      view.setUint16(o + 22, n.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    common(central, 6);
    central.setUint32(42, at, true);
    parts.push(local.buffer, n, bytes);
    directory.push(central.buffer, n);
    at += 30 + n.length + bytes.length;
  }
  const size = directory.reduce((sum, d) => sum + d.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
}

/** A zip's files as a Map of name → () => Promise<Uint8Array>; throws when it is not one. */
export async function openZip(blob) {
  const all = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(all.buffer);
  let end = all.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('not a zip');
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), start = view.getUint32(at + 42, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(all.subarray(at + 46, at + 46 + nameLength));
    files.set(name, async () => {
      const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
      const bytes = all.subarray(from, from + packed);
      if (method === 0) return bytes;
      if (method !== 8) throw new Error('packed in a way this page does not know');
      return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}
