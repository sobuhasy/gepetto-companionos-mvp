/* Per-model view controls. Rendering, media and companion identity stay in the app. */
(function (root) {
  'use strict';
  const DEFAULT = Object.freeze({ preset: 'conversation', modelType: 'auto', zoom: 1, offsetX: 0, offsetY: 0 });
  const contextKey = value => JSON.stringify([value.profileId, value.companionMode]);
  const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback;
  function normalize(value = {}) {
    if (!value || typeof value !== 'object') value = {};
    return { preset: value.preset === 'close' ? 'close' : 'conversation', modelType: ['full-body', 'bust'].includes(value.modelType) ? value.modelType : 'auto',
      zoom: bounded(value.zoom, 1, .5, 2.5), offsetX: bounded(value.offsetX, 0, -.75, .75), offsetY: bounded(value.offsetY, 0, -.75, .75) };
  }
  const fields = { preset: 'framing-preset', modelType: 'framing-model-type', zoom: 'framing-zoom', offsetX: 'framing-offset-x', offsetY: 'framing-offset-y' };

  class CompanionCharacterFraming {
    constructor(options) {
      this.options = options; this.element = options.element; this.generation = 0; this.edit = 0;
      this.current = null; this.view = { ...DEFAULT }; this.loading = false; this.reloading = false; this.unavailable = false; this.disposed = false;
      this.serial = Promise.resolve(); this.timer = null; this.probe = 0;
      for (const [field, id] of Object.entries(fields)) this.element(id).addEventListener(field === 'preset' || field === 'modelType' ? 'change' : 'input', () => this.change());
      this.element('framing-reset').addEventListener('click', () => this.reset());
      this.element('framing-reload').addEventListener('click', () => { void this.reload(); });
      this.show();
    }
    context() { return { ...this.options.getContext() }; }
    valid(record, isCurrent = () => true) { return !this.disposed && record?.generation === this.generation && contextKey(record.context) === contextKey(this.context()) && isCurrent(); }
    matches(modelUrl) { return this.valid(this.current) && this.current.modelUrl === modelUrl && !this.current.preview && !this.loading && !this.unavailable; }
    enabled() { return this.valid(this.current) && this.current.enabled && !this.current.preview && !this.loading && !this.reloading && !this.unavailable; }
    message(text, status = 'info') { if (this.disposed) return; const el = this.element('framing-status'); el.textContent = text; el.dataset.status = status; }
    show() {
      let name = this.current?.modelUrl?.split('/').pop() || '';
      try { name = decodeURIComponent(name).replace(/\.model3\.json$/i, ''); } catch { name = 'Local character'; }
      this.element('framing-current').textContent = this.current
        ? `${this.unavailable ? 'Previous model framing' : 'Current model'}: ${name}${this.current.preview ? ' (preview)' : ''}`
        : 'Current model: none';
      for (const [field, id] of Object.entries(fields)) { this.element(id).value = String(this.view[field]); this.element(id).disabled = !this.enabled(); }
      this.element('framing-reset').disabled = !this.enabled();
      this.element('framing-reload').hidden = !this.unavailable;
      this.element('framing-reload').disabled = this.loading || this.reloading || typeof this.options.reload !== 'function';
      this.element('framing-zoom-value').textContent = `${this.view.zoom.toFixed(2)}×`;
      this.element('framing-offset-x-value').textContent = this.view.offsetX.toFixed(2);
      this.element('framing-offset-y-value').textContent = this.view.offsetY.toFixed(2);
      if (!this.current && !this.loading && !this.unavailable && !this.reloading) this.message('Load an authorized character to adjust its framing.');
    }
    cancelPending() { if (this.timer !== null) root.clearTimeout(this.timer); this.timer = null; ++this.edit; }
    async prepare(modelUrl, { isCurrent = () => true, preview = false, preserveCurrent = false } = {}) {
      const probe = ++this.probe, context = this.context(), previous = this.current;
      const canReuse = preserveCurrent && this.valid(previous) && previous.modelUrl === modelUrl && !this.loading && !this.unavailable;
      let record;
      const stage = () => {
        this.cancelPending();
        record = { generation: ++this.generation, context, modelUrl, preview, enabled: false, assetKey: null, framing: { ...DEFAULT }, dirty: false };
        this.loading = true; this.show(); this.message('Loading this character’s framing…');
      };
      if (!canReuse) stage();
      try {
        const query = `companionMode=${encodeURIComponent(context.companionMode)}&modelUrl=${encodeURIComponent(modelUrl)}`;
        const saved = await this.options.request(`/api/appearance/framing?${query}`);
        if (this.disposed || probe !== this.probe || contextKey(context) !== contextKey(this.context()) || !isCurrent()) return null;
        if (saved.profileId !== context.profileId || saved.modelUrl !== modelUrl) throw new Error('The active character changed while framing loaded.');
        if (canReuse && this.current === previous && saved.assetKey === previous.assetKey && saved.enabled === true && preview === previous.preview) { previous.reuse = true; return previous; }
        if (!record) stage();
        record.framing = normalize(saved.framing || DEFAULT); record.assetKey = saved.assetKey;
        record.enabled = saved.enabled === true && typeof saved.assetKey === 'string' && saved.assetKey.length > 0;
        // An unsuccessful switch invalidates request ownership, not the live
        // adjustment retained for the prior model. Reuse it only in its exact
        // asset/context scope; never resume the cancelled write automatically.
        if (previous?.dirty && this.current === previous && previous.modelUrl === modelUrl
          && contextKey(previous.context) === contextKey(context) && typeof saved.assetKey === 'string' && saved.assetKey === previous.assetKey) {
          record.framing = normalize(previous.framing); record.dirty = true;
        }
      } catch (error) {
        if (this.disposed || probe !== this.probe || contextKey(context) !== contextKey(this.context()) || !isCurrent()) return null;
        if (!record) stage();
        if (!this.valid(record, isCurrent)) return null;
        record.error = error.message || 'Framing preferences could not be read.';
      }
      return record;
    }
    beginLoad(record, { isCurrent = () => true } = {}) {
      if (!this.valid(record, isCurrent)) return false;
      this.cancelPending(); this.loading = true; this.show(); this.message('Loading character resources; framing controls will resume when loading finishes.');
      return true;
    }
    complete(record, loaded, { isCurrent = () => true } = {}) {
      if (!this.valid(record, isCurrent)) return false;
      if (loaded !== true) { this.fail(record, { isCurrent }); return false; }
      this.current = record; this.loading = false; this.unavailable = false; this.view = normalize(record.framing); this.show();
      const diagnostics = this.options.getRenderer().getFraming?.().diagnostics;
      const details = diagnostics?.message ? ` ${diagnostics.message}` : '';
      this.message(record.preview ? 'Outfit or recovery preview: framing is read only until this appearance is equipped.'
        : !record.enabled ? record.error || 'Framing is unavailable until this model’s local assets are ready.'
          : record.dirty ? `Previous temporary framing retained. Adjust a control to save this model’s view.${details}`
            : `Adjust the current live canvas. Changes save locally for this model.${details}`, record.dirty ? 'warning' : record.enabled && !record.preview ? 'ready' : 'info');
      return true;
    }
    fail(record, { isCurrent = () => true } = {}) {
      if (!this.valid(record, isCurrent)) return;
      this.loading = false; this.unavailable = true; this.show();
      this.message('The character did not load. Previous framing values are retained. After graphics recovery, use Reload saved character to reconnect its controls; unsaved previews will be discarded.', 'warning');
    }
    async reload() {
      if (this.disposed || !this.unavailable || this.loading || this.reloading || typeof this.options.reload !== 'function') return false;
      const generation = this.generation, context = this.context();
      this.reloading = true; this.show(); this.message('Reloading the saved character. Any unsaved outfit preview will close.');
      try {
        const loaded = await this.options.reload();
        if (!this.disposed && generation === this.generation && contextKey(context) === contextKey(this.context()) && loaded !== true && this.unavailable) this.message('The saved character could not be reloaded. Check its local files and graphics diagnostics, then retry.', 'warning');
        return loaded === true;
      } catch (error) {
        if (!this.disposed && generation === this.generation && contextKey(context) === contextKey(this.context())) this.message(`${error.message || 'The saved character could not be reloaded.'} Retry after checking its local files and graphics diagnostics.`, 'error');
        return false;
      } finally { this.reloading = false; if (!this.disposed) this.show(); }
    }
    clear() { this.cancelPending(); ++this.generation; ++this.probe; this.current = null; this.loading = false; this.unavailable = false; this.show(); }
    change() {
      if (!this.enabled()) return;
      this.view = normalize(Object.fromEntries(Object.entries(fields).map(([field, id]) => [field, this.element(id).value])));
      this.current.framing = { ...this.view };
      this.current.dirty = true;
      this.options.getRenderer().setFraming(this.view); this.show(); this.message('Framing updated on the live canvas. Saving locally…');
      this.schedule(this.view);
    }
    reset() {
      if (!this.enabled()) return;
      this.options.getRenderer().resetFraming(); this.view = { ...DEFAULT }; this.show();
      this.current.framing = { ...this.view };
      this.current.dirty = true;
      this.message('Framing reset on the live canvas. Saving locally…'); this.schedule(null);
    }
    schedule(framing) {
      this.cancelPending(); const edit = this.edit, record = this.current;
      const value = framing === null ? null : { ...framing };
      this.timer = root.setTimeout(() => { this.timer = null; this.persist(record, value, edit); }, 180);
    }
    persist(record, framing, edit) {
      this.serial = this.serial.catch(() => {}).then(async () => {
        if (!this.valid(record) || this.current !== record || this.edit !== edit || !this.enabled()) return false;
        try {
          const saved = await this.options.request('/api/appearance/framing', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...record.context, modelUrl: record.modelUrl, assetKey: record.assetKey, framing }) });
          if (!this.valid(record) || this.current !== record || this.edit !== edit) return false;
          if (saved.profileId !== record.context.profileId || saved.modelUrl !== record.modelUrl || saved.assetKey !== record.assetKey) throw new Error('The saved framing belongs to a different character.');
          record.dirty = false;
          this.message('Framing saved locally for this model.', 'ready'); return true;
        } catch (error) {
          if (this.valid(record) && this.current === record && this.edit === edit) this.message(`${error.message || 'Framing could not be saved.'} The current view is temporary; retry the adjustment.`, 'error');
          return false;
        }
      });
      return this.serial;
    }
    dispose() { this.cancelPending(); this.disposed = true; ++this.generation; ++this.probe; }
  }
  root.CompanionCharacterFraming = CompanionCharacterFraming;
  if (typeof module !== 'undefined' && module.exports) module.exports = { CompanionCharacterFraming, normalize, DEFAULT };
})(typeof window !== 'undefined' ? window : globalThis);
