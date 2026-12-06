/* Host-independent Cubism canvas renderer. No microphone, TTS, IPC or socket ownership. */
(function (root) {
  'use strict';
  const DEFAULT_PARAMETERS = Object.freeze({
    angleX: 'ParamAngleX', angleY: 'ParamAngleY', angleZ: 'ParamAngleZ',
    bodyAngleX: 'ParamBodyAngleX', eyeLOpen: 'ParamEyeLOpen', eyeROpen: 'ParamEyeROpen',
    eyeBallX: 'ParamEyeBallX', eyeBallY: 'ParamEyeBallY', browLY: 'ParamBrowLY',
    browRY: 'ParamBrowRY', mouthOpen: 'ParamMouthOpenY', mouthForm: 'ParamMouthForm', breath: 'ParamBreath',
  });
  const activities = new Set(['idle', 'listening', 'thinking', 'speaking']);
  const emotions = new Set(['neutral', 'love', 'angry', 'sad', 'amazed', 'sleepy', 'nervous']);
  const frameworks = new WeakMap();
  let sdkLoading;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const DEFAULT_FRAMING = Object.freeze({ preset: 'conversation', modelType: 'auto', zoom: 1, offsetX: 0, offsetY: 0 });
  const FRAMING_CROPS = Object.freeze([0.45, 0.5, 0.55, 0.6, 0.85]);
  const identityMatrix = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function normalizeFraming(value, base = DEFAULT_FRAMING) {
    const framing = { ...DEFAULT_FRAMING };
    for (const input of [base, value]) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) continue;
      if (['conversation', 'close'].includes(input.preset)) framing.preset = input.preset;
      if (['auto', 'full-body', 'bust'].includes(input.modelType)) framing.modelType = input.modelType;
      for (const key of ['zoom', 'offsetX', 'offsetY']) {
        if (typeof input[key] === 'number' && Number.isFinite(input[key])) framing[key] = clamp(input[key], key === 'zoom' ? 0.5 : -0.75, key === 'zoom' ? 2.5 : 0.75);
      }
    }
    return framing;
  }

  function matrixSnapshot(matrix) {
    const values = typeof matrix?.getArray === 'function' ? matrix.getArray() : matrix;
    if (!values || values.length !== 16) return null;
    const snapshot = new Float32Array(16);
    for (let index = 0; index < 16; index++) {
      if (!Number.isFinite(values[index])) return null;
      snapshot[index] = values[index];
      if (!Number.isFinite(snapshot[index])) return null;
    }
    return snapshot;
  }

  function fallbackFraming(model, reason) {
    let aspect = 1;
    try {
      const width = model.getCanvasWidth(), height = model.getCanvasHeight();
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 && Number.isFinite(width / height)) aspect = clamp(width / height, 0.01, 100);
    } catch { /* Missing geometry retains the nominal canvas fit. */ }
    return { source: 'canvas', nominalAspect: aspect, bounds: null, excludedAccessories: 0, message: reason };
  }

  /** One bounded neutral-pose estimate, in authored model-matrix space. No texture reads. */
  function estimateFramingBounds(model, modelMatrix = identityMatrix()) {
    const fallback = reason => fallbackFraming(model, reason);
    try {
      const matrix = matrixSnapshot(modelMatrix);
      const positionsFor = model.getDrawableVertexPositions || model.getDrawableVertices;
      if (!matrix || typeof positionsFor !== 'function' || typeof model.getDrawableCount !== 'function'
          || typeof model.getDrawableVertexIndices !== 'function' || typeof model.getDrawableOpacity !== 'function'
          || typeof model.getDrawableDynamicFlagIsVisible !== 'function') return fallback('Visible mesh geometry is unavailable; using the nominal canvas fit.');
      const count = model.getDrawableCount();
      if (!Number.isInteger(count) || count < 1 || count > 2048) return fallback('Mesh inspection limits were reached; using the nominal canvas fit.');
      const meshes = [];
      let totalVertices = 0, totalIndices = 0, totalArea = 0;
      for (let index = 0; index < count; index++) {
        const opacity = model.getDrawableOpacity(index);
        // A visible drawable can also supply masks. Only hidden/transparent artwork is omitted.
        if (!model.getDrawableDynamicFlagIsVisible(index) || !Number.isFinite(opacity) || opacity <= 0.01) continue;
        const positions = positionsFor.call(model, index), indices = model.getDrawableVertexIndices(index);
        const vertexCount = typeof model.getDrawableVertexCount === 'function' ? model.getDrawableVertexCount(index) : positions?.length / 2;
        const indexCount = typeof model.getDrawableVertexIndexCount === 'function' ? model.getDrawableVertexIndexCount(index) : indices?.length;
        if (!Number.isInteger(vertexCount) || vertexCount < 0 || !Number.isInteger(indexCount) || indexCount < 0
            || !positions || positions.length < vertexCount * 2 || !indices || indices.length < indexCount || indexCount % 3) return fallback('Mesh geometry is invalid; using the nominal canvas fit.');
        totalVertices += vertexCount; totalIndices += indexCount;
        if (totalVertices > 100000 || totalIndices > 300000) return fallback('Mesh inspection limits were reached; using the nominal canvas fit.');
        const mesh = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity, area: 0, indexCount, indices };
        const point = vertex => {
          if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) return null;
          const x = positions[vertex * 2], y = positions[vertex * 2 + 1];
          if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
          const result = { x: matrix[0] * x + matrix[4] * y + matrix[12], y: matrix[1] * x + matrix[5] * y + matrix[13] };
          return Number.isFinite(result.x) && Number.isFinite(result.y) && Math.abs(result.x) <= 1e6 && Math.abs(result.y) <= 1e6 ? result : null;
        };
        mesh.point = point;
        for (let offset = 0; offset < indexCount; offset += 3) {
          const a = point(indices[offset]), b = point(indices[offset + 1]), c = point(indices[offset + 2]);
          if (!a || !b || !c) return fallback('Mesh geometry is invalid; using the nominal canvas fit.');
          const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
          if (area <= 1e-10) continue;
          mesh.area += area;
          for (const vertex of [a, b, c]) {
            mesh.left = Math.min(mesh.left, vertex.x); mesh.right = Math.max(mesh.right, vertex.x);
            mesh.bottom = Math.min(mesh.bottom, vertex.y); mesh.top = Math.max(mesh.top, vertex.y);
          }
        }
        if (mesh.area > 0) { meshes.push(mesh); totalArea += mesh.area; }
      }
      if (!meshes.length || !Number.isFinite(totalArea) || totalArea <= 0) return fallback('No usable visible mesh geometry was found; using the nominal canvas fit.');
      const union = entries => entries.reduce((bounds, mesh) => ({
        left: Math.min(bounds.left, mesh.left), right: Math.max(bounds.right, mesh.right),
        bottom: Math.min(bounds.bottom, mesh.bottom), top: Math.max(bounds.top, mesh.top),
      }), { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity });
      const significant = meshes.filter(mesh => mesh.area >= totalArea * 0.005);
      const core = union(significant.length ? significant : meshes);
      const paddingX = (core.right - core.left) * 0.15, paddingY = (core.top - core.bottom) * 0.15;
      const retained = meshes.filter(mesh => mesh.area >= totalArea * 0.005
        || (mesh.right >= core.left - paddingX && mesh.left <= core.right + paddingX && mesh.top >= core.bottom - paddingY && mesh.bottom <= core.top + paddingY));
      const bounds = union(retained);
      if (bounds.right - bounds.left <= 1e-6 || bounds.top - bounds.bottom <= 1e-6) return fallback('Visible mesh bounds are degenerate; using the nominal canvas fit.');
      // Cache horizontal extents of the fixed upper-region crops. Feet and low
      // accessories should not move the conversational centre or set its width.
      const upperBounds = {};
      for (const fraction of FRAMING_CROPS) upperBounds[fraction] = { left: Infinity, right: -Infinity };
      for (const mesh of retained) {
        for (let offset = 0; offset < mesh.indexCount; offset += 3) {
          const triangle = [mesh.point(mesh.indices[offset]), mesh.point(mesh.indices[offset + 1]), mesh.point(mesh.indices[offset + 2])];
          const [a, b, c] = triangle;
          if (!a || !b || !c) return fallback('Mesh geometry changed during inspection; using the nominal canvas fit.');
          if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) <= 2e-10) continue;
          for (const fraction of FRAMING_CROPS) {
            const cutoff = bounds.top - (bounds.top - bounds.bottom) * fraction;
            const horizontal = upperBounds[fraction];
            const include = x => { horizontal.left = Math.min(horizontal.left, x); horizontal.right = Math.max(horizontal.right, x); };
            for (let vertex = 0; vertex < 3; vertex++) {
              const a = triangle[vertex], b = triangle[(vertex + 1) % 3];
              if (!a || !b) return fallback('Mesh geometry changed during inspection; using the nominal canvas fit.');
              if (a.y >= cutoff) include(a.x);
              if ((a.y >= cutoff) !== (b.y >= cutoff)) include(a.x + (b.x - a.x) * (cutoff - a.y) / (b.y - a.y));
            }
          }
        }
      }
      return { source: 'mesh', bounds, upperBounds, excludedAccessories: meshes.length - retained.length,
        message: 'Approximate visible-mesh framing. Transparent pixels inside meshes and anatomy cannot be inferred.' };
    } catch { return fallback('Mesh inspection was unavailable; using the nominal canvas fit.'); }
  }

  function usableFramingBounds(bounds) {
    if (!bounds || ![bounds.left, bounds.right, bounds.bottom, bounds.top].every(value => Number.isFinite(value) && Math.abs(value) <= 1e6)) return false;
    const width = bounds.right - bounds.left, height = bounds.top - bounds.bottom;
    return Number.isFinite(width) && Number.isFinite(height) && width > 1e-6 && height > 1e-6;
  }

  function framingDiagnostics(estimate, framing) {
    const bounds = estimate?.bounds;
    const tall = estimate?.source === 'mesh' && usableFramingBounds(bounds) && (bounds.top - bounds.bottom) / (bounds.right - bounds.left) >= 2.1;
    const classification = framing.modelType === 'full-body' || (framing.modelType === 'auto' && tall) ? 'full-body'
      : framing.modelType === 'bust' ? 'bust' : 'uncertain';
    let message = estimate?.message || 'Load a model to estimate its framing.';
    if (classification === 'uncertain') message += ' Body framing is uncertain; the whole available bounds are retained. Choose a model type or adjust zoom and position.';
    else if (framing.modelType === 'auto') message += ' Tall geometry suggests a full-body export; this is a heuristic, not anatomy detection.';
    return { source: estimate?.source === 'mesh' ? 'mesh' : 'canvas', classification, message,
      heuristic: framing.modelType === 'auto', excludedAccessories: Number.isInteger(estimate?.excludedAccessories)
        && estimate.excludedAccessories >= 0 && estimate.excludedAccessories <= 2048 ? estimate.excludedAccessories : 0 };
  }

  function computeFramingView(estimate, viewportAspect, preferences) {
    const framing = normalizeFraming(preferences);
    if (estimate?.source === 'mesh' && !usableFramingBounds(estimate.bounds)) estimate = {
      source: 'canvas', nominalAspect: 1, message: 'Mesh bounds are invalid or exceed framing limits; using the nominal canvas fit.',
    };
    const diagnostics = framingDiagnostics(estimate, framing);
    const supportedAspect = Number.isFinite(viewportAspect) && viewportAspect >= 1e-6 && viewportAspect <= 1e6;
    const aspect = supportedAspect ? viewportAspect : 1;
    if (!supportedAspect) {
      diagnostics.viewportFallback = true;
      diagnostics.message += ' Viewport aspect is unsupported; using a conservative square projection until the canvas has usable dimensions.';
    }
    let scale, centerX = 0, centerY = 0;
    const bounds = estimate?.bounds;
    if (estimate?.source === 'mesh' && usableFramingBounds(bounds)) {
      let fraction = 1;
      if (diagnostics.classification === 'full-body') fraction = framing.modelType === 'auto'
        ? (framing.preset === 'close' ? 0.5 : 0.6) : (framing.preset === 'close' ? 0.45 : 0.55);
      else if (diagnostics.classification === 'bust' && framing.preset === 'close') fraction = 0.85;
      const upper = estimate.upperBounds?.[fraction];
      const focus = fraction < 1 && upper && [upper.left, upper.right].every(value => Number.isFinite(value) && Math.abs(value) <= 1e6)
        && upper.left >= bounds.left && upper.right <= bounds.right && upper.right - upper.left > 1e-6 ? upper : bounds;
      const width = focus.right - focus.left, height = (bounds.top - bounds.bottom) * fraction;
      centerX = focus.left + width / 2;
      scale = Math.min(1.84 * aspect / width, 1.84 / height);
      // Anchor the base fit near the top even when width limits its scale.
      // Subsequent manual zoom still operates around the view centre.
      centerY = bounds.top - 0.92 / scale;
    } else {
      const nominalAspect = Number.isFinite(estimate?.nominalAspect) && estimate.nominalAspect > 0 ? clamp(estimate.nominalAspect, 0.01, 100) : 1;
      scale = 0.92 * Math.min(1, aspect / nominalAspect);
    }
    // Bound a single shared scale; never clamp X and Y independently.
    scale = clamp(scale * framing.zoom, 1e-8, 1e6);
    return { scaleX: scale / aspect, scaleY: scale, translateX: framing.offsetX - centerX * scale / aspect,
      translateY: framing.offsetY - centerY * scale, diagnostics };
  }

  /** Column-major view * authored-model matrix: each transform is applied exactly once. */
  function composeFramingMatrix(view, modelMatrix) {
    const matrix = matrixSnapshot(modelMatrix) || identityMatrix();
    if (!view || ![view.scaleX, view.scaleY, view.translateX, view.translateY].every(Number.isFinite)
        || view.scaleX <= 0 || view.scaleY <= 0) view = { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 };
    const largestView = Math.max(Math.abs(view.scaleX), Math.abs(view.scaleY), Math.abs(view.translateX), Math.abs(view.translateY));
    const viewFactor = largestView > 1e14 ? 1e14 / largestView : 1;
    const scaleX = view.scaleX * viewFactor, scaleY = view.scaleY * viewFactor;
    const translateX = view.translateX * viewFactor, translateY = view.translateY * viewFactor;
    const values = new Float64Array(16);
    let largest = 0;
    for (let column = 0; column < 4; column++) {
      const offset = column * 4;
      values[offset] = scaleX * matrix[offset] + translateX * matrix[offset + 3];
      values[offset + 1] = scaleY * matrix[offset + 1] + translateY * matrix[offset + 3];
      values[offset + 2] = matrix[offset + 2]; values[offset + 3] = matrix[offset + 3];
      largest = Math.max(largest, Math.abs(values[offset]), Math.abs(values[offset + 1]));
    }
    // Extremely malformed authored origins/scales get a conservative shared 2D
    // reduction before Float32 conversion instead of independent axis clipping.
    const factor = largest > 1e14 ? 1e14 / largest : 1;
    const result = new Float32Array(16);
    for (let column = 0; column < 4; column++) {
      const offset = column * 4;
      result[offset] = values[offset] * factor; result[offset + 1] = values[offset + 1] * factor;
      result[offset + 2] = values[offset + 2]; result[offset + 3] = values[offset + 3];
    }
    return result;
  }

  function localAssetUrl(path, base, extension) {
    if (typeof path !== 'string' || !path || /[\\\u0000-\u001f]/.test(path)) throw new Error('Invalid local model asset path.');
    // Decode before checking so encoded traversal and alternate separators cannot bypass containment.
    let decoded;
    try { decoded = decodeURIComponent(path); } catch { throw new Error('Invalid model asset encoding.'); }
    if (decoded.split('/').includes('..') || /[\\%?#:\u0000-\u001f]/.test(decoded) || path.startsWith('//')) {
      throw new Error('Model assets must stay inside the local /models/ directory.');
    }
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith('/models/') || !url.pathname.toLowerCase().endsWith(extension)) {
      throw new Error(`Expected a local /models/ asset ending in ${extension}.`);
    }
    return url.href;
  }

  function poseForState(state, seconds, mouth) {
    const phase = seconds % 4.7;
    const blink = phase > 4.5 ? Math.abs(phase - 4.6) / 0.1 : 1;
    const pose = { angleX: Math.sin(seconds * 0.7) * 2, angleY: Math.sin(seconds * 0.5),
      angleZ: Math.sin(seconds * 0.4), bodyAngleX: Math.sin(seconds * 0.55),
      eyeLOpen: blink, eyeROpen: blink, eyeBallX: 0, eyeBallY: 0,
      browLY: 0, browRY: 0, mouthForm: 0, mouthOpen: 0, breath: (Math.sin(seconds * 1.8) + 1) / 2 };
    if (state.activity === 'listening') Object.assign(pose, { angleX: 3, angleY: 7, angleZ: -4, bodyAngleX: 2, browLY: 0.25, browRY: 0.25 });
    if (state.activity === 'thinking') Object.assign(pose, { angleX: -12, angleY: 8, angleZ: 7, eyeBallX: 0.65, eyeBallY: 0.4, eyeLOpen: blink * 0.7, eyeROpen: blink * 0.7, browLY: 0.4, browRY: -0.15 });
    if (state.activity === 'speaking') Object.assign(pose, { angleY: Math.sin(seconds * 4) * 2, bodyAngleX: Math.sin(seconds * 2) * 2, mouthForm: 0.15, mouthOpen: clamp(mouth, 0, 1) });
    switch (state.emotion) {
      case 'love': Object.assign(pose, { mouthForm: 0.8, browLY: 0.35, browRY: 0.35 }); break;
      case 'angry': Object.assign(pose, { mouthForm: -0.5, browLY: -0.75, browRY: -0.75 }); break;
      case 'sad': Object.assign(pose, { mouthForm: -0.6, angleY: -5, browLY: -0.4, browRY: -0.4 }); break;
      case 'amazed': Object.assign(pose, { browLY: 0.8, browRY: 0.8, eyeLOpen: blink * 1.2, eyeROpen: blink * 1.2 }); break;
      case 'sleepy': Object.assign(pose, { eyeLOpen: blink * 0.35, eyeROpen: blink * 0.35, angleY: -4 }); break;
      case 'nervous': Object.assign(pose, { angleZ: Math.sin(seconds * 5) * 2, browLY: 0.5, browRY: -0.3, mouthForm: -0.25 }); break;
    }
    return pose;
  }

  class Live2DParameterDriver {
    constructor(model, framework, setting, overrides = {}) {
      this.model = model;
      this.parameters = new Map();
      const known = new Map();
      for (let i = 0; i < model.getParameterCount(); i++) known.set(model.getParameterId(i), i);
      const idManager = framework.getIdManager();
      for (const [key, id] of Object.entries({ ...DEFAULT_PARAMETERS, ...overrides })) {
        const index = known.get(idManager.getId(id));
        if (index !== undefined) this.parameters.set(key, [index]);
      }
      // Prefer the rig's own LipSync group, unless the user explicitly maps the mouth.
      if (!overrides.mouthOpen && setting.getLipSyncParameterCount()) {
        const indices = [];
        for (let i = 0; i < setting.getLipSyncParameterCount(); i++) {
          const index = known.get(setting.getLipSyncParameterId(i));
          if (index !== undefined) indices.push(index);
        }
        if (indices.length) this.parameters.set('mouthOpen', indices);
      }
      if (setting.getEyeBlinkParameterCount && !overrides.eyeLOpen && !overrides.eyeROpen) {
        const indices = [];
        for (let i = 0; i < setting.getEyeBlinkParameterCount(); i++) {
          const index = known.get(setting.getEyeBlinkParameterId(i));
          if (index !== undefined) indices.push(index);
        }
        if (indices.length) { this.parameters.set('eyeLOpen', indices); this.parameters.delete('eyeROpen'); this.groupedEyes = true; }
      }
    }
    apply(pose) {
      for (const [key, indices] of this.parameters) {
        for (const index of indices) {
          this.model.setParameterValueByIndex(index, clamp(pose[key], this.model.getParameterMinimumValue(index), this.model.getParameterMaximumValue(index)));
        }
      }
    }
    closeMouth() {
      for (const index of this.parameters.get('mouthOpen') || []) this.model.setParameterValueByIndex(index, 0);
    }
    get missing() { return Object.keys(DEFAULT_PARAMETERS).filter(key => !this.parameters.has(key) && !(key === 'eyeROpen' && this.groupedEyes)); }
  }

  function script(src) {
    return new Promise((resolve, reject) => {
      const element = document.createElement('script');
      element.src = src;
      element.onload = resolve;
      element.onerror = () => { element.remove(); reject(new Error('Install the official Cubism SDK with npm run setup:live2d. See docs/native-live2d.md.')); };
      document.head.appendChild(element);
    });
  }
  async function loadOfficialSdk() {
    if (root.CompanionCubism && root.Live2DCubismCore) return root.CompanionCubism;
    sdkLoading ??= (async () => {
      if (!root.Live2DCubismCore) await script('/live2d/live2dcubismcore.min.js');
      if (!root.CompanionCubism) await script('/live2d/cubism-framework.js');
      if (!root.CompanionCubism || !root.Live2DCubismCore) throw new Error('The local Cubism SDK is incomplete. Run setup:live2d again.');
      return root.CompanionCubism;
    })().catch(error => { sdkLoading = undefined; throw error; });
    return sdkLoading;
  }
  function acquireFramework(sdk) {
    const count = frameworks.get(sdk) || 0;
    if (!count) {
      if (!sdk.CubismFramework.startUp()) throw new Error('Cubism Core could not start. Check the installed SDK version.');
      sdk.CubismFramework.initialize();
    }
    frameworks.set(sdk, count + 1);
  }
  function releaseFramework(sdk) {
    const count = frameworks.get(sdk) || 0;
    if (count > 1) frameworks.set(sdk, count - 1);
    else { frameworks.delete(sdk); sdk.CubismFramework.dispose(); sdk.CubismFramework.cleanUp(); }
  }
  function decodeImage(blob, signal) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(blob);
      const finish = (error) => {
        image.onload = image.onerror = null;
        signal.removeEventListener('abort', abort);
        URL.revokeObjectURL(url);
        if (error) { image.src = ''; reject(error); } else resolve(image);
      };
      const abort = () => finish(new DOMException('Model load cancelled', 'AbortError'));
      image.onload = () => finish();
      image.onerror = () => finish(new Error('A Live2D texture could not be decoded.'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort(); else image.src = url;
    });
  }

  class NativeLive2DRenderer {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.options = options;
      this.fetch = options.fetch || root.fetch.bind(root);
      this.getSdk = options.getSdk || loadOfficialSdk;
      this.decodeImage = options.decodeImage || decodeImage;
      this.raf = options.requestAnimationFrame || root.requestAnimationFrame.bind(root);
      this.cancelRaf = options.cancelAnimationFrame || root.cancelAnimationFrame.bind(root);
      this.origin = options.origin || root.location.origin;
      this.state = { activity: 'idle', emotion: 'neutral' };
      this.mouth = 0;
      this.framing = normalizeFraming();
      this.requestedLoad = null;
      this.generation = 0;
      this.disposed = false;
      this.loading = 0;
      this.idleWaiters = [];
      this.contextLost = false;
      this.resetSdkWhenIdle = false;
      this.resource = null;
      this.pointer = { x: 0, y: 0 };
      this.gaze = { x: 0, y: 0 };
      this.onPointerMove = event => {
        // Follow a cursor without taking ownership of touch gestures or playback.
        if (event.pointerType === 'touch' || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        const bounds = this.canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        this.pointer.x = clamp((event.clientX - bounds.left) / bounds.width * 2 - 1, -1, 1);
        this.pointer.y = clamp(1 - (event.clientY - bounds.top) / bounds.height * 2, -1, 1);
      };
      this.onPointerLeave = () => { this.pointer.x = this.pointer.y = 0; };
      this.onLost = event => {
        event.preventDefault();
        this.contextLost = true;
        this.unload();
        this.resetSdkWhenIdle = true;
        if (!this.loading) this.releaseSdk();
        this.status('error', 'Graphics context lost. Waiting for the browser to restore it.');
      };
      this.onRestored = async () => {
        this.contextLost = false;
        if (this.loading) await new Promise(resolve => this.idleWaiters.push(resolve));
        const requested = this.requestedLoad;
        if (requested?.path && !this.disposed && !this.contextLost) this.loadModel(requested.path, requested.parameterMap, requested.framing).catch(() => {});
      };
      canvas.addEventListener('webglcontextlost', this.onLost);
      canvas.addEventListener('webglcontextrestored', this.onRestored);
      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointerleave', this.onPointerLeave);
      canvas.addEventListener('pointercancel', this.onPointerLeave);
    }
    status(status, message, extra = {}) { this.options.onStatus?.({ status, message, ...extra }); }
    setFraming(preferences) {
      this.framing = normalizeFraming(preferences, this.framing);
      if (this.requestedLoad?.committed) this.requestedLoad.framing = Object.freeze({ ...this.framing });
      return this.getFraming();
    }
    resetFraming() { return this.setFraming(DEFAULT_FRAMING); }
    getFraming() {
      return { framing: { ...this.framing }, diagnostics: framingDiagnostics(this.resource?.framingEstimate, this.framing) };
    }
    setState(state) {
      this.state = { activity: activities.has(state?.activity) ? state.activity : 'idle', emotion: emotions.has(state?.emotion) ? state.emotion : 'neutral' };
      if (this.state.activity !== 'speaking') this.setMouth(0);
    }
    setMouth(level) {
      this.mouth = this.state.activity === 'speaking' && Number.isFinite(level) ? clamp(level, 0, 1) : 0;
      if (!this.mouth) this.resource?.driver?.closeMouth();
    }
    async read(url, signal) {
      // Do not follow redirects out of the local asset tree, even if a model was edited externally.
      const response = await this.fetch(url, { signal, redirect: 'error', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Local Live2D asset was unavailable (${response.status}). Check the model path and its companion files.`);
      return response;
    }
    async loadModel(path, parameterMap = {}, framing) {
      if (this.disposed) throw new Error('Live2D renderer has been disposed.');
      const nextFraming = normalizeFraming(framing);
      const nextParameterMap = Object.freeze(parameterMap && typeof parameterMap === 'object' && !Array.isArray(parameterMap) ? { ...parameterMap } : {});
      this.unload();
      const requestedLoad = { path, parameterMap: nextParameterMap, framing: Object.freeze({ ...nextFraming }), committed: false };
      this.requestedLoad = requestedLoad;
      this.modelUrl = path;
      this.parameterMap = nextParameterMap;
      if (this.contextLost) return false;
      if (!path) { this.status('empty', 'Choose an authorized local .model3.json model to show your companion.'); return false; }
      const generation = this.generation;
      const controller = new AbortController();
      this.controller = controller;
      const { signal } = controller;
      ++this.loading;
      let resource;
      const check = () => { if (generation !== this.generation || signal.aborted || this.disposed) throw new DOMException('Model load cancelled', 'AbortError'); };
      this.status('loading', 'Loading local Live2D model…');
      try {
        const url = localAssetUrl(path, `${this.origin}/`, '.model3.json');
        const sdk = await this.getSdk(); check();
        if (!this.sdk) { acquireFramework(sdk); this.sdk = sdk; }
        const contextOptions = { alpha: true, premultipliedAlpha: true, antialias: true };
        const gl = this.canvas.getContext('webgl2', contextOptions) || this.canvas.getContext('webgl', contextOptions);
        if (!gl) throw new Error('WebGL is unavailable in this browser.');
        this.gl = gl;
        const buffer = await (await this.read(url, signal)).arrayBuffer(); check();
        const json = JSON.parse(new TextDecoder().decode(buffer));
        const refs = json.FileReferences;
        if (json.Version !== 3 || !refs || typeof refs.Moc !== 'string' || !Array.isArray(refs.Textures) || !refs.Textures.length) {
          throw new Error('Expected a Cubism 3+ .model3.json with a moc3 and texture files.');
        }
        resource = { sdk, gl, textures: [], user: new sdk.CubismUserModel() };
        resource.setting = new sdk.CubismModelSettingJson(buffer, buffer.byteLength);
        const moc = await (await this.read(localAssetUrl(refs.Moc, url, '.moc3'), signal)).arrayBuffer(); check();
        resource.user.loadModel(moc, true);
        resource.model = resource.user.getModel();
        if (!resource.model) throw new Error('Cubism could not load this moc3. Check model integrity and SDK compatibility.');
        const matrix = resource.user.getModelMatrix();
        matrix.setHeight(2);
        // Cubism drawable coordinates already use the model's exported origin.
        // centerX/Y would apply a second offset and crop ordinary centered rigs.
        if (json.Layout && sdk.csmMap) {
          const layout = new sdk.csmMap();
          for (const [key, value] of Object.entries(json.Layout)) {
            if (Number.isFinite(value)) {
              if (typeof layout.setValue === 'function') layout.setValue(key, value);
              else layout.set(key, value);
            }
          }
          matrix.setupFromLayout(layout);
        }
        resource.modelMatrix = matrixSnapshot(matrix) || identityMatrix();
        resource.user.createRenderer(this.canvas.width, this.canvas.height);
        const renderer = resource.user.getRenderer();
        renderer.startUp(gl);
        renderer.setIsPremultipliedAlpha(true);
        for (let i = 0; i < refs.Textures.length; i++) {
          const response = await this.read(localAssetUrl(refs.Textures[i], url, '.png'), signal);
          const image = await this.decodeImage(await response.blob(), signal); check();
          const texture = gl.createTexture();
          if (!texture) throw new Error('Unable to allocate a Live2D texture.');
          resource.textures.push(texture);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          renderer.bindTexture(i, texture);
        }
        if (refs.Physics && sdk.CubismPhysics) {
          const data = await (await this.read(localAssetUrl(refs.Physics, url, '.physics3.json'), signal)).arrayBuffer(); check();
          resource.physics = sdk.CubismPhysics.create(data, data.byteLength);
        }
        if (refs.Pose && sdk.CubismPose) {
          const data = await (await this.read(localAssetUrl(refs.Pose, url, '.pose3.json'), signal)).arrayBuffer(); check();
          resource.pose = sdk.CubismPose.create(data, data.byteLength);
        }
        if (renderer.loadShaders) {
          if (!sdk.prepareRenderer) throw new Error('The Cubism shader bridge is missing. Run npm run setup:live2d again.');
          // The SDK owns these async fetches. Await completion even if this load is
          // superseded, so Framework disposal cannot race shader compilation.
          await sdk.prepareRenderer(renderer, gl, '/live2d/shaders/'); check();
        }
        resource.driver = new Live2DParameterDriver(resource.model, sdk.CubismFramework, resource.setting, nextParameterMap);
        resource.model.update();
        resource.framingEstimate = estimateFramingBounds(resource.model, resource.modelMatrix);
        resource.projection = new sdk.CubismMatrix44();
        this.resource = resource;
        this.framing = nextFraming;
        requestedLoad.committed = true;
        this.status('ready', 'Local Live2D model ready.', { missingParameters: resource.driver.missing });
        this.lastFrame = null;
        this.frame = this.raf(time => this.draw(time, resource, generation));
        return true;
      } catch (error) {
        this.release(resource);
        if (generation !== this.generation || signal.aborted || this.disposed) return false;
        this.setMouth(0);
        this.status('error', error.message || 'Live2D model could not be loaded.');
        throw error;
      } finally {
        --this.loading;
        // Aborted fetch/decode work must release its model before SDK teardown.
        if (!this.loading) {
          if (this.disposed || this.resetSdkWhenIdle) this.releaseSdk();
          for (const resolve of this.idleWaiters.splice(0)) resolve();
        }
      }
    }
    draw(time, expectedResource = this.resource, generation = this.generation) {
      if (generation !== this.generation || expectedResource !== this.resource || this.disposed) return;
      this.frame = null;
      const resource = this.resource;
      if (!resource || this.disposed) return;
      try {
        const { gl, model, driver, user, projection } = resource;
        if (!this.canvas.clientWidth || !this.canvas.clientHeight) {
          this.frame = this.raf(next => this.draw(next, resource, generation));
          return;
        }
        const dt = this.lastFrame === null ? 1 / 60 : clamp((time - this.lastFrame) / 1000, 0, 0.1);
        this.lastFrame = time;
        const ratio = Math.min(root.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(this.canvas.clientWidth * ratio));
        const height = Math.max(1, Math.round(this.canvas.clientHeight * ratio));
        if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
        model.loadParameters();
        const pose = poseForState(this.state, time / 1000, this.mouth);
        const follow = 1 - Math.exp(-dt * 10);
        this.gaze.x += (this.pointer.x - this.gaze.x) * follow;
        this.gaze.y += (this.pointer.y - this.gaze.y) * follow;
        pose.angleX += this.gaze.x * 8;
        pose.angleY += this.gaze.y * 5;
        pose.eyeBallX = clamp(pose.eyeBallX + this.gaze.x * 0.65, -1, 1);
        pose.eyeBallY = clamp(pose.eyeBallY + this.gaze.y * 0.45, -1, 1);
        driver.apply(pose);
        resource.physics?.evaluate(model, dt);
        resource.pose?.updateParameters(model, dt);
        // Physics/pose must never reopen a mouth after playback stops.
        if (!pose.mouthOpen) driver.closeMouth();
        model.update();
        const aspect = width / height;
        const view = computeFramingView(resource.framingEstimate, aspect, this.framing);
        projection.setMatrix(composeFramingMatrix(view, resource.modelMatrix));
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const renderer = user.getRenderer();
        renderer.setMvpMatrix(projection);
        renderer.setRenderState(null, [0, 0, width, height]);
        renderer.drawModel();
        this.frame = this.raf(next => this.draw(next, resource, generation));
      } catch (error) {
        this.unload();
        this.status('error', error.message || 'Live2D rendering stopped.');
      }
    }
    release(resource) {
      if (!resource || resource.released) return;
      resource.released = true;
      const actions = [() => resource.user.release(),
        ...resource.textures.map(texture => () => resource.gl.deleteTexture(texture)),
        () => { if (resource.physics) resource.sdk.CubismPhysics.delete(resource.physics); },
        () => { if (resource.pose) resource.sdk.CubismPose.delete(resource.pose); },
        () => resource.setting?.release()];
      for (const action of actions) { try { action(); } catch { /* Continue releasing remaining resources after device loss. */ } }
    }
    unload() {
      ++this.generation;
      this.controller?.abort();
      this.controller = null;
      if (this.frame != null) this.cancelRaf(this.frame);
      this.frame = null;
      this.mouth = 0;
      const resource = this.resource;
      this.resource = null;
      this.release(resource);
      if (this.gl && !this.gl.isContextLost()) { this.gl.clearColor(0, 0, 0, 0); this.gl.clear(this.gl.COLOR_BUFFER_BIT); }
    }
    releaseSdk() {
      if (this.sdk) { releaseFramework(this.sdk); this.sdk = null; }
      this.resetSdkWhenIdle = false;
    }
    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      this.unload();
      this.canvas.removeEventListener('webglcontextlost', this.onLost);
      this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
      this.canvas.removeEventListener('pointermove', this.onPointerMove);
      this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
      this.canvas.removeEventListener('pointercancel', this.onPointerLeave);
      if (!this.loading) this.releaseSdk();
    }
  }
  const api = { NativeLive2DRenderer, Live2DParameterDriver, poseForState, localAssetUrl, DEFAULT_PARAMETERS,
    DEFAULT_FRAMING, normalizeFraming, estimateFramingBounds, computeFramingView, composeFramingMatrix };
  if (typeof module !== 'undefined') module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : window);
