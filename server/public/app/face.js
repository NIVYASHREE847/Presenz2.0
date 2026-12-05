// Camera, QR scanning and face capture for the web app.
import { Liveness } from './liveness.js';

const CAMERA_HELP = 'Allow the camera for this site and try again.';
async function openCamera(video, facingMode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera works only on an https:// address.');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (e) {
    throw new Error({
      NotAllowedError: CAMERA_HELP,
      NotFoundError: 'No camera was found on this device.',
      NotReadableError: 'Another app is using the camera. Close it (for example a video call) and try again.',
    }[e.name] || `Could not start the camera: ${e.message}`);
  }
  video.srcObject = stream;
  video.muted = true;
  video.setAttribute('playsinline', '');
  await video.play();
  return () => { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
}

// Runs check() on each new camera picture until it returns a value, the signal is aborted, or time runs out.
async function eachFrame(video, signal, timeoutMs, check) {
  const until = performance.now() + timeoutMs;
  for (;;) {
    if (signal.aborted) throw new Error('Cancelled');
    if (performance.now() > until) throw new Error('Time out. Use good light and try again.');
    if (video.videoWidth) {
      const result = await check();
      if (result !== undefined) return result;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}

export async function scanQr(video, signal) {
  const { default: jsQR } = await import('./vendor/jsqr.mjs');
  const stop = await openCamera(video, 'environment');
  try {
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d', { willReadFrequently: true });
    return await eachFrame(video, signal, 90_000, () => {
      const scale = Math.min(1, 800 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      g.drawImage(video, 0, 0, canvas.width, canvas.height);
      const code = jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
      return code?.data.startsWith('ATT1.') ? code.data : undefined;
    });
  } finally { stop(); }
}

// Downloads one file and reports its bytes. A download that stalls for 20 s or fails is tried again.
async function download(url, onBytes) {
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    let got = 0, timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 20_000); };
    try {
      alive();
      const res = await fetch(url, { signal: stop.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parts = [], reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        parts.push(value);
        got += value.length;
        onBytes(value.length);
      }
      const all = new Uint8Array(got);
      let at = 0;
      for (const part of parts) { all.set(part, at); at += part.length; }
      return all;
    } catch (e) {
      onBytes(-got);
      if (attempt >= 4) throw new Error('The internet link is too slow or was lost, so the face check could not load. Check the link and try again.');
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    } finally { clearTimeout(timer); }
  }
}

const BIG_FILES = { wasm: ['vision/vision_wasm_internal.wasm', 14665716], task: ['models/face_landmarker.task', 3758596], net: ['models/MobileFaceNet.tflite', 5233396] };
let loading = null;
let downloading = null;
/** How much of the face check has been downloaded, 0-100. */
export const progress = { percent: 0 };

function downloadFiles() {
  downloading ??= (async () => {
    const root = new URL('./vendor/', import.meta.url).pathname;
    const total = Object.values(BIG_FILES).reduce((s, [, size]) => s + size, 0);
    let bytes = 0;
    const count = (n) => { bytes += n; progress.percent = Math.min(99, Math.floor((bytes / total) * 100)); };
    return Promise.all(Object.values(BIG_FILES).map(([path]) => download(root + path, count)));
  })();
  downloading.catch(() => { downloading = null; });
  return downloading;
}
/** Only downloads the face check files, in the background. The heavy set-up waits for the camera, so pages stay smooth. */
export function prefetchModels() { downloadFiles().catch(() => {}); }

/** Downloads (if needed) and sets up the face models once. */
export function loadModels() {
  loading ??= (async () => {
    const [wasm, task, network] = await downloadFiles();
    const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    const [vision, litert] = await Promise.all([import('./vendor/vision/vision.mjs'), import('./vendor/litert/litert.mjs')]);
    const base = new URL('./vendor/', import.meta.url).pathname;
    const files = { wasmLoaderPath: base + 'vision/vision_wasm_internal.js', wasmBinaryPath: wasmUrl };
    const tracker = await vision.FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetBuffer: task, delegate: 'CPU' },
      runningMode: 'VIDEO', numFaces: 2, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    });
    URL.revokeObjectURL(wasmUrl);
    await litert.loadLiteRt(base + 'litert/');
    const net = await litert.loadAndCompile(network, { accelerator: 'wasm' });
    progress.percent = 100;
    return { tracker, net, litert };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

const deg = (r) => (r * 180) / Math.PI;
function readFrame(result, w, h) {
  const faces = result.faceLandmarks.length;
  if (faces !== 1) return { faces };
  const xs = result.faceLandmarks[0].map((p) => p.x * w), ys = result.faceLandmarks[0].map((p) => p.y * h);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const shape = (n) => result.faceBlendshapes[0].categories.find((c) => c.categoryName === n)?.score ?? 0;
  const m = result.facialTransformationMatrixes[0].data;
  return {
    faces, blink: Math.min(shape('eyeBlinkLeft'), shape('eyeBlinkRight')),
    yaw: deg(Math.atan2(m[8], m[10])), roll: deg(Math.atan2(m[1], m[0])),
    x: (x0 + x1) / 2 / w, y: (y0 + y1) / 2 / w, size: (x1 - x0) / Math.min(w, h),
    box: { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, side: Math.max(x1 - x0, y1 - y0) * 1.1 },
  };
}

// Same steps as FaceEmbedder in the Android app: 112x112 crop, (value - 127.5) / 128, face given twice, first result used
async function embed(models, video, box) {
  const n = 112, canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, box.cx - box.side / 2, box.cy - box.side / 2, box.side, box.side, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data, one = n * n * 3, input = new Float32Array(2 * one);
  for (let i = 0, k = 0; i < n * n; i++) for (let c = 0; c < 3; c++, k++) input[k] = input[k + one] = (px[i * 4 + c] - 127.5) / 128;
  const tensor = new models.litert.Tensor(input, [2, n, n, 3]);
  const [out] = await models.net.run(tensor);
  const v = Array.from(out.toTypedArray()).slice(0, 192);
  tensor.delete(); out.delete();
  const norm = Math.max(1e-10, Math.hypot(...v));
  return v.map((x) => x / norm);
}

export async function captureFace(video, needed, signal, onMessage) {
  onMessage('Starting the camera...');
  const stop = await openCamera(video, 'user'); // camera first, so the user sees at once that it works
  try {
    if (signal.aborted) throw new Error('Cancelled');
    const loadingText = () => onMessage(progress.percent < 99 ? `Camera is ready. Loading face check: ${progress.percent}%` : 'Camera is ready. Starting face check...');
    loadingText();
    const ticker = setInterval(() => { if (!signal.aborted) loadingText(); }, 500);
    let models;
    try {
      models = await Promise.race([
        loadModels(),
        new Promise((_, stopped) => signal.addEventListener('abort', () => stopped(new Error('Cancelled')), { once: true })),
      ]);
    } finally { clearInterval(ticker); }
    const live = new Liveness(needed);
    let samples = [], lastTime = -1;
    return await eachFrame(video, signal, 45_000, async () => {
      const t = Math.max(performance.now(), lastTime + 1);
      lastTime = t;
      const frame = readFrame(models.tracker.detectForVideo(video, t), video.videoWidth, video.videoHeight);
      const { message, capture } = live.update(frame, t);
      if (live.taken === 0) samples = []; // the check started again
      onMessage(message);
      if (capture) samples.push(await embed(models, video, frame.box));
      return live.done && samples.length >= needed ? samples : undefined;
    });
  } finally { stop(); }
}
