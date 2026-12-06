const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_FRAMING, normalizeFraming, estimateFramingBounds, computeFramingView, composeFramingMatrix } = require('../source/web/public/live2d-renderer');

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be near ${expected}`);
const matrix = (scale = 1, x = 0, y = 0) => new Float32Array([scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);
const project = (values, x, y) => ({ x: values[0] * x + values[4] * y + values[12], y: values[1] * x + values[5] * y + values[13] });
function rectangle(left, right, bottom, top, extra = {}) {
  return { positions: new Float32Array([left, bottom, right, bottom, right, top, left, top]), indices: new Uint16Array([0, 1, 2, 0, 2, 3]), visible: true, opacity: 1, ...extra };
}
function model(meshes, width = 10, height = 10) {
  return {
    getCanvasWidth: () => width, getCanvasHeight: () => height,
    getDrawableCount: () => meshes.length,
    getDrawableVertexCount: index => meshes[index].positions.length / 2,
    getDrawableVertexIndexCount: index => meshes[index].indices.length,
    getDrawableVertexPositions: index => meshes[index].positions,
    getDrawableVertexIndices: index => meshes[index].indices,
    getDrawableOpacity: index => meshes[index].opacity,
    getDrawableDynamicFlagIsVisible: index => meshes[index].visible,
    getDrawableMasks: () => meshes.map(mesh => mesh.masks || new Int32Array()),
    getDrawableMaskCounts: () => new Int32Array(meshes.map(mesh => mesh.masks?.length || 0)),
  };
}

test('framing preferences validate finite values and preserve bounded explicit choices', () => {
  assert.deepEqual(normalizeFraming(), DEFAULT_FRAMING);
  assert.deepEqual(normalizeFraming({ preset: 'close', modelType: 'bust', zoom: 99, offsetX: -99, offsetY: 99, unknown: 'discard' }), {
    preset: 'close', modelType: 'bust', zoom: 2.5, offsetX: -0.75, offsetY: 0.75,
  });
  assert.deepEqual(normalizeFraming({ preset: 'evil', modelType: 'head', zoom: NaN, offsetX: Infinity, offsetY: '1' }, { ...DEFAULT_FRAMING, zoom: 1.4 }), { ...DEFAULT_FRAMING, zoom: 1.4 });
  assert.equal(normalizeFraming({ zoom: -100 }).zoom, 0.5);
  assert.deepEqual(normalizeFraming(null), DEFAULT_FRAMING);
});

test('visible geometry replaces padded export canvas bounds without texture or anatomy inference', () => {
  const estimate = estimateFramingBounds(model([rectangle(-0.2, 0.2, -0.4, 0.4)], 1000, 1000));
  assert.equal(estimate.source, 'mesh');
  near(estimate.bounds.top, 0.4);
  const view = computeFramingView(estimate, 1, DEFAULT_FRAMING);
  near(view.scaleY * estimate.bounds.top + view.translateY, 0.92);
  assert.ok(view.scaleY > 2, 'compact artwork gets a visible fit despite large export canvas padding');
  assert.match(view.diagnostics.message, /Transparent pixels inside meshes and anatomy cannot be inferred/);
});

test('tiny and large raw exports yield the same framing after their authored model scale', () => {
  const small = estimateFramingBounds(model([rectangle(-0.001, 0.001, -0.002, 0.002)]), matrix(1000));
  const large = estimateFramingBounds(model([rectangle(-1000, 1000, -2000, 2000)]), matrix(0.001));
  for (const key of ['left', 'right', 'bottom', 'top']) near(small.bounds[key], large.bounds[key], 1e-5);
  near(computeFramingView(small, 0.75).scaleY, computeFramingView(large, 0.75).scaleY, 1e-5);
});

test('hidden and zero-opacity mask geometry is omitted while visible mask providers stay included', () => {
  const meshes = [
    rectangle(-0.5, 0.5, 0, 2, { masks: new Int32Array([1, 2, 3]) }),
    rectangle(-0.7, 0.7, 1.8, 2.2),
    rectangle(-100, 100, -100, 100, { visible: false }),
    rectangle(-200, 200, -200, 200, { opacity: 0 }),
  ];
  const estimate = estimateFramingBounds(model(meshes));
  assert.equal(estimate.source, 'mesh');
  near(estimate.bounds.left, -0.7); near(estimate.bounds.right, 0.7); near(estimate.bounds.top, 2.2);
  assert.equal(estimate.bounds.bottom, 0);
});

test('tiny distant accessories do not shrink the subject and nearby ears retain headroom', () => {
  const estimate = estimateFramingBounds(model([
    rectangle(-0.4, 0.4, 0, 3), rectangle(-0.5, 0.5, 2.5, 4),
    rectangle(-0.5, -0.49, 3.95, 4.2), rectangle(100, 100.01, 100, 100.01),
  ]));
  assert.equal(estimate.excludedAccessories, 1);
  near(estimate.bounds.top, 4.2);
  assert.ok(estimate.bounds.right < 1);
});

test('upper-region triangle extents keep asymmetrical feet out of the conversational horizontal centre', () => {
  const estimate = estimateFramingBounds(model([rectangle(-0.4, 0.4, 0, 4), rectangle(0, 2, 0, 1.2)]));
  assert.equal(estimate.bounds.right, 2);
  const view = computeFramingView(estimate, 0.75, { modelType: 'full-body' });
  near(view.translateX, 0);
  near(estimate.upperBounds[0.55].left, -0.4);
  near(estimate.upperBounds[0.55].right, 0.4);
  near(view.scaleY * 4 + view.translateY, 0.92);
});

test('full-body and close presets use bounded upper regions and preserve top headroom', () => {
  const estimate = estimateFramingBounds(model([rectangle(-0.5, 0.5, 0, 4)]));
  const conversation = computeFramingView(estimate, 1, { modelType: 'full-body' });
  const close = computeFramingView(estimate, 1, { modelType: 'full-body', preset: 'close' });
  near(conversation.scaleY, 1.84 / (4 * 0.55));
  near(close.scaleY, 1.84 / (4 * 0.45));
  near(conversation.scaleY * 4 + conversation.translateY, 0.92);
  near(close.scaleY * 4 + close.translateY, 0.92);
  const automatic = computeFramingView(estimate, 1);
  near(automatic.scaleY, 1.84 / (4 * 0.6));
  assert.equal(automatic.diagnostics.classification, 'full-body');
  assert.match(automatic.diagnostics.message, /heuristic, not anatomy detection/);
});

test('uncertain geometry stays whole and explicit bust close remains conservative', () => {
  const estimate = estimateFramingBounds(model([rectangle(-1, 1, 0, 3)]));
  const automatic = computeFramingView(estimate, 1);
  const automaticClose = computeFramingView(estimate, 1, { preset: 'close' });
  near(automatic.scaleY, 1.84 / 3);
  assert.equal(automatic.diagnostics.classification, 'uncertain');
  assert.equal(automaticClose.scaleY, automatic.scaleY);
  assert.match(automatic.diagnostics.message, /whole available bounds/);
  const bust = computeFramingView(estimate, 1, { modelType: 'bust' });
  near(bust.scaleY, automatic.scaleY);
  const close = computeFramingView(estimate, 1, { modelType: 'bust', preset: 'close' });
  near(close.scaleY, 1.84 / (3 * 0.85));
});

test('authored origin and scale compose exactly once with the geometric view', () => {
  const authored = matrix(2, 5, -3);
  const estimate = estimateFramingBounds(model([rectangle(-0.5, 0.5, 0, 2)]), authored);
  assert.deepEqual(estimate.bounds, { left: 4, right: 6, bottom: -3, top: 1 });
  const view = computeFramingView(estimate, 0.8, { modelType: 'bust' });
  const mvp = composeFramingMatrix(view, authored);
  const centre = project(mvp, 0, 1);
  near(centre.x, 0); near(centre.y, 0);
  const top = project(mvp, 0, 2);
  near(top.y, 0.92);
  near(mvp[0], view.scaleX * 2);
  near(mvp[5], view.scaleY * 2);
  const shifted = computeFramingView(estimate, 0.8, { modelType: 'bust', zoom: 1.5, offsetX: 0.2, offsetY: -0.3 });
  const shiftedCentre = project(composeFramingMatrix(shifted, authored), 0, 1);
  near(shiftedCentre.x, 0.2); near(shiftedCentre.y, -0.3);
});

test('wide, square and narrow viewports retain uniform screen-pixel scale', () => {
  const authored = matrix(0.5, 3, 1);
  const estimate = estimateFramingBounds(model([rectangle(-0.5, 0.5, 0, 3)]), authored);
  for (const [width, height] of [[1200, 400], [600, 600], [320, 900], [4000, 100], [100, 10000]]) {
    const view = computeFramingView(estimate, width / height, { modelType: 'bust', zoom: 1.2 });
    const mvp = composeFramingMatrix(view, authored);
    near(mvp[0] * width, mvp[5] * height, Math.max(1e-4, Math.abs(mvp[5] * height) * 1e-6));
    near(view.scaleX * (width / height), view.scaleY, 1e-10);
    assert.equal(view.diagnostics.viewportFallback, undefined);
    assert.ok(Array.from(mvp).every(Number.isFinite));
  }
});

test('malformed, hidden, degenerate and over-budget geometry falls back to nominal fit', () => {
  const invalidIndex = rectangle(-1, 1, -1, 1, { indices: new Uint16Array([0, 1, 99]) });
  const invalidVertex = rectangle(-1, 1, -1, 1);
  invalidVertex.positions[0] = NaN;
  const excessive = model([rectangle(-1, 1, -1, 1)]);
  excessive.getDrawableCount = () => 2049;
  const vertexBudget = model([rectangle(-1, 1, -1, 1, { positions: new Float32Array(200002) })]);
  const cases = [model([invalidIndex]), model([invalidVertex]), model([rectangle(0, 0, 0, 0)]), model([rectangle(-100, 100, -100, 100, { opacity: 0 })]), excessive, vertexBudget, {}];
  for (const item of cases) {
    const estimate = estimateFramingBounds(item);
    assert.equal(estimate.source, 'canvas');
    const view = computeFramingView(estimate, 0.75, { zoom: Infinity });
    assert.ok([view.scaleX, view.scaleY, view.translateX, view.translateY].every(Number.isFinite));
  }
  const fallback = estimateFramingBounds({ getCanvasWidth: () => 2, getCanvasHeight: () => 4 });
  near(computeFramingView(fallback, 0.25).scaleY, 0.92 * 0.25 / 0.5, 1e-12);
});

test('unsupported matrix values never become nonfinite mesh projections', () => {
  const invalid = Array.from(matrix()); invalid[0] = 1e300;
  const estimate = estimateFramingBounds(model([rectangle(-1, 1, -1, 1)]), invalid);
  assert.equal(estimate.source, 'canvas');
  const view = computeFramingView(estimate, NaN, { offsetX: NaN });
  assert.ok(Array.from(composeFramingMatrix(view, invalid)).every(Number.isFinite));
});

test('overflowing spans, enormous origins and extreme aspect ratios produce finite uniform Float32 views', () => {
  const estimates = [
    { source: 'mesh', bounds: { left: -1e308, right: 1e308, bottom: -1e308, top: 1e308 }, excludedAccessories: Infinity },
    { source: 'mesh', bounds: { left: 1e308, right: 1e308, bottom: 1e308, top: 1e308 } },
    { source: 'mesh', bounds: { left: 999999, right: 1000000, bottom: 999999, top: 1000000 } },
    { source: 'mesh', bounds: { left: 999999, right: 999999.000002, bottom: 999999, top: 999999.000002 } },
    { source: 'canvas', nominalAspect: Number.MIN_VALUE },
    { source: 'canvas', nominalAspect: 1e308 },
  ];
  for (const estimate of estimates) for (const aspect of [Number.MIN_VALUE, 1e308, 0, Infinity, NaN, 0.75]) {
    const effectiveAspect = Number.isFinite(aspect) && aspect >= 1e-6 && aspect <= 1e6 ? aspect : 1;
    const view = computeFramingView(estimate, aspect, { zoom: 2.5, offsetX: 0.75, offsetY: -0.75 });
    for (const value of Object.values(view)) if (typeof value === 'number') assert.ok(Number.isFinite(value));
    assert.ok(Number.isFinite(view.diagnostics.excludedAccessories));
    near(view.scaleX * effectiveAspect, view.scaleY, Math.max(1e-12, view.scaleY * 1e-12));
    for (const authored of [matrix(), matrix(3e38, 2e38, -2e38)]) {
      const mvp = composeFramingMatrix(view, authored);
      assert.ok(Array.from(mvp).every(Number.isFinite));
      near(mvp[0] * effectiveAspect, mvp[5], Math.max(1e-8, Math.abs(mvp[5]) * 1e-6));
    }
  }
});

test('only unsupported nonphysical aspect ratios request an explicit square fallback', () => {
  const estimate = estimateFramingBounds(model([rectangle(-1, 1, -1, 1)]));
  for (const aspect of [Number.MIN_VALUE, 1e308, NaN, 0, -1]) {
    const view = computeFramingView(estimate, aspect);
    assert.equal(view.diagnostics.viewportFallback, true);
    assert.match(view.diagnostics.message, /Viewport aspect is unsupported/);
    near(view.scaleX, view.scaleY);
  }
});

test('width-limited full-body, bust and uncertain fits retain a small default top margin', () => {
  const estimate = estimateFramingBounds(model([rectangle(-2, 2, 0, 4)]));
  for (const modelType of ['full-body', 'bust', 'auto']) {
    const view = computeFramingView(estimate, 0.25, { modelType });
    near(view.scaleY * 4 + view.translateY, 0.92);
    near(view.scaleX * 4, 1.84);
    const zoomed = computeFramingView(estimate, 0.25, { modelType, zoom: 1.5, offsetY: -0.2 });
    near(zoomed.translateY, view.translateY * 1.5 - 0.2, 1e-12);
    near(zoomed.scaleY * 4 + zoomed.translateY, 0.92 * 1.5 - 0.2);
  }
  const fallback = computeFramingView({ source: 'canvas', nominalAspect: 1 }, 0.25);
  assert.equal(fallback.translateY, 0, 'nominal canvas fallback retains its existing centred fit');
});
