import {
  Box3,
  DirectionalLight,
  Group,
  HemisphereLight,
  ImageBitmapLoader,
  Line,
  LoadingManager,
  Material,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Points,
  Scene,
  Sphere,
  Texture,
  WebGLRenderer,
} from 'three';
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

/** A failure whose message tells the viewer more than "the file may be damaged". */
export class ModelError extends Error {}

export interface Model {
  draw(canvas: HTMLCanvasElement, yaw: number, pitch: number): void;
  dispose(): void;
}

// Browsers keep only about 16 WebGL contexts alive, so every card shares this
// renderer and copies its frame into a plain 2D canvas.
let shared: WebGLRenderer | null = null;

function stage(): WebGLRenderer {
  if (shared) return shared;
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch {
    throw new ModelError('3D graphics are not available in this browser. The original is still attached.');
  }
  // Cards keep their last frame. The next draw starts a fresh context.
  renderer.domElement.addEventListener('webglcontextlost', () => {
    if (shared === renderer) shared = null;
    renderer.dispose();
  });
  shared = renderer;
  return shared;
}

function disposeScene(scene: Scene): void {
  scene.traverse((object) => {
    if (!(object instanceof Mesh || object instanceof Line || object instanceof Points)) return;
    object.geometry.dispose();
    for (const material of [object.material].flat()) {
      if (!(material instanceof Material)) continue;
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture)) continue;
        value.dispose();
        if (value.image instanceof ImageBitmap) value.image.close();
      }
      material.dispose();
    }
  });
}

const MAX_TEXTURE = 2048;

/**
 * Decode images stored in the file without a blob: URL, which an MCP App's
 * content policy blocks, and no larger than a card can show.
 */
function decodeImagesInPlace(parser: GLTFParser): void {
  const load = parser.loadImageSource.bind(parser);
  const decoded = new Map<number, Promise<Texture>>();
  parser.loadImageSource = (index, loader) => {
    const image = parser.json.images[index];
    if (image.bufferView === undefined || !(loader instanceof ImageBitmapLoader)) return load(index, loader);
    const earlier = decoded.get(index);
    if (earlier) return earlier.then((texture) => texture.clone());
    const decode = async () => {
      const options = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' } as const;
      const bytes: ArrayBuffer = await parser.getDependency('bufferView', image.bufferView);
      let bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }), options);
      const shrink = MAX_TEXTURE / Math.max(bitmap.width, bitmap.height);
      if (shrink < 1) {
        const full = bitmap;
        bitmap = await createImageBitmap(full, {
          ...options,
          resizeWidth: Math.max(1, Math.round(full.width * shrink)),
          resizeHeight: Math.max(1, Math.round(full.height * shrink)),
        });
        full.close();
      }
      const texture = new Texture(bitmap);
      texture.needsUpdate = true;
      return texture;
    };
    const texture = decode();
    decoded.set(index, texture);
    return texture;
  };
}

/** Read a single-file GLB. Files it links to are never fetched. */
export async function openModel(blob: Blob): Promise<Model> {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => (/^(blob|data):/.test(url) ? url : 'data:,'));
  const loader = new GLTFLoader(manager).register((parser) => {
    decodeImagesInPlace(parser);
    return { name: 'PMX_images_in_place' };
  });
  const gltf = await loader.parseAsync(await blob.arrayBuffer(), '').catch((error: unknown) => {
    if (/draco|meshopt|ktx2/i.test(String(error)))
      throw new ModelError(
        'It uses mesh or texture compression, which previews cannot read. The original is still attached.',
      );
    throw error;
  });
  const bounds = new Box3().setFromObject(gltf.scene);
  if (bounds.isEmpty()) throw new ModelError('It contains nothing to show. The original is still attached.');

  // Centre the model and scale it to a unit sphere, so any size fills the card.
  const sphere = bounds.getBoundingSphere(new Sphere());
  const model = new Group();
  gltf.scene.position.sub(sphere.center);
  model.add(gltf.scene);
  model.scale.setScalar(1 / (sphere.radius || 1));
  const scene = new Scene();
  const light = new DirectionalLight('white', 1.2);
  light.position.set(3, 5, 4);
  // Filtering a room environment blocks the first frame on software WebGL.
  // Keep some diffuse colour on metals that would otherwise reflect a black room.
  model.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    for (const material of [object.material].flat()) {
      if (material instanceof MeshStandardMaterial) material.metalness = Math.min(material.metalness, 0.7);
    }
  });
  scene.add(model, light, new HemisphereLight('white', 0x999999, 1.8));
  const camera = new PerspectiveCamera(35, 1, 0.1, 100);

  return {
    draw(canvas, yaw, pitch) {
      const { width, height } = canvas;
      if (!width || !height) return;
      const renderer = stage();
      camera.aspect = width / height;
      const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect));
      const distance = 1 / Math.sin(half);
      camera.position.set(
        distance * Math.sin(yaw) * Math.cos(pitch),
        distance * Math.sin(pitch),
        distance * Math.cos(yaw) * Math.cos(pitch),
      );
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
      if (renderer.domElement.width !== width || renderer.domElement.height !== height)
        renderer.setSize(width, height, false);
      renderer.render(scene, camera);
      const target = canvas.getContext('2d');
      target?.clearRect(0, 0, width, height);
      target?.drawImage(renderer.domElement, 0, 0);
    },
    dispose: () => disposeScene(scene),
  };
}
