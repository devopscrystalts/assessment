/**
 * Puts the MediaPipe runtime and models in `client/public/mediapipe/`.
 *
 * Self-hosted rather than loaded from jsDelivr, which is the library's default:
 * a corporate proxy blocks the CDN, so face detection would fail on exactly the
 * managed laptops this runs on — and fail at the moment an assessment starts.
 *
 * Not committed (about 45 MB) and not a postinstall hook (CI should not reach
 * the network to install). Run it once:
 *
 *   npm run setup:proctoring
 *
 * If it has never been run, proctoring degrades to browser-only signals and
 * records that it did — see `client/src/features/proctoring/useProctoring.ts`.
 */
import { cp, mkdir, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const OUT = join(process.cwd(), 'client', 'public', 'mediapipe');

/**
 * Two models.
 *
 * The face landmarker answers presence, count, head pose and gaze. The object
 * detector answers the one question none of those can — is there a phone in
 * shot — and is the int8 build (4.6 MB) rather than float32 (13.8 MB) because
 * it runs beside the landmarker on a candidate's laptop and the accuracy
 * difference on "is that a phone" does not justify tripling the download.
 */
const MODELS = [
  {
    file: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    minBytes: 1_000_000,
  },
  {
    file: 'efficientdet_lite0.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite',
    minBytes: 1_000_000,
  },
];

await mkdir(OUT, { recursive: true });

// The WASM ships inside the package we already depend on, so it never needs
// downloading — only copying to somewhere Vite will serve.
//
// Located by walking up from the entry point rather than resolving
// `package.json` directly: the package's `exports` map does not expose it, so
// `require.resolve('@mediapipe/tasks-vision/package.json')` throws.
const wasmDir = await findWasmDir();
await cp(wasmDir, OUT, { recursive: true });
console.log(`copied WASM runtime from ${wasmDir}`);

async function findWasmDir() {
  let dir = dirname(require.resolve('@mediapipe/tasks-vision'));
  for (let i = 0; i < 4; i += 1) {
    const candidate = join(dir, 'wasm');
    try {
      if ((await stat(candidate)).isDirectory()) return candidate;
    } catch {
      // Not at this level; keep walking up towards the package root.
    }
    dir = dirname(dir);
  }
  throw new Error('Could not find the tasks-vision wasm directory. Run `pnpm install` first.');
}

let failed = false;

for (const model of MODELS) {
  const modelPath = join(OUT, model.file);
  try {
    const existing = await stat(modelPath);
    if (existing.size > model.minBytes) {
      console.log(`${model.file} already present, skipping download`);
      continue;
    }
  } catch {
    // Not there yet — fall through and fetch it.
  }

  console.log(`downloading ${model.url}`);
  const res = await fetch(model.url);
  if (!res.ok) {
    console.error(
      `failed: ${res.status} ${res.statusText}`,
      'Proctoring degrades to whatever the models it does have can answer.',
    );
    failed = true;
    continue;
  }
  await writeFile(modelPath, Buffer.from(await res.arrayBuffer()));
  console.log(`wrote ${modelPath}`);
}

process.exit(failed ? 1 : 0);
