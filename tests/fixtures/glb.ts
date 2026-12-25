import { crc32, deflateSync } from 'node:zlib';

/** A square PNG, blue above and yellow below. */
export function splitPng(size: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8);
  const row = (rgb: number[]) => Buffer.from([0, ...Array.from({ length: size }, () => rgb).flat()]);
  const [blue, yellow] = [row([0, 0, 255]), row([255, 255, 0])];
  const pixels = Buffer.concat(Array.from({ length: size }, (_, y) => (y < size / 2 ? blue : yellow)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function glb(json: Record<string, unknown>, bin = Buffer.alloc(0)): Buffer {
  const chunk = (type: number, data: Buffer, fill: number) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(padded.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, padded]);
  };
  const chunks = [chunk(0x4e4f534a, Buffer.from(JSON.stringify(json)), 0x20)];
  if (bin.length) chunks.push(chunk(0x004e4942, bin, 0));
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('glTF');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}

/** Two upright panels: one shows `png` from inside the file, one links to an image on another site. */
export function texturedGlb(png: Buffer): Buffer {
  const positions = Buffer.from(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]).buffer);
  const uvs = Buffer.from(new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]).buffer);
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer);
  const parts = [positions, uvs, indices, png];
  let byteOffset = 0;
  const bufferViews = parts.map((part) => {
    const view = { buffer: 0, byteOffset, byteLength: part.length };
    byteOffset += part.length;
    return view;
  });
  const primitive = (material: number) => ({ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material });
  const material = (index: number) => ({
    doubleSided: true,
    pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 },
  });
  return glb(
    {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 1, translation: [2.2, 0, 0] }],
      meshes: [{ primitives: [primitive(0)] }, { primitives: [primitive(1)] }],
      materials: [material(0), material(1)],
      textures: [{ source: 0 }, { source: 1 }],
      images: [{ bufferView: 3, mimeType: 'image/png' }, { uri: 'https://example.com/spy.png' }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
        { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
      bufferViews,
      buffers: [{ byteLength: byteOffset }],
    },
    Buffer.concat(parts),
  );
}

/** Runs in the page: average height (0 top, 1 bottom) of the blue and the yellow pixels a canvas shows. */
export function splitHeights(canvas: HTMLCanvasElement): { blue: number; yellow: number } {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  const sum = { blue: 0, yellow: 0 };
  const count = { blue: 0, yellow: 0 };
  for (let i = 0; i < data.length; i += 4) {
    const [r, , b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    if (a < 200 || Math.abs(b - r) < 60) continue;
    const colour = b > r ? 'blue' : 'yellow';
    sum[colour] += Math.floor(i / 4 / canvas.width) / canvas.height;
    count[colour]++;
  }
  return { blue: sum.blue / count.blue, yellow: sum.yellow / count.yellow };
}
