/* One local library; the existing app owns rendering, media and identity. */
(function (root) {
  'use strict';
  function localModel(value) {
    if (typeof value !== 'string' || value.length > 1024 || !value.startsWith('/models/') || !value.endsWith('.model3.json')) return false;
    try { const decoded = decodeURIComponent(value); return !/[\\:%?#\u0000-\u001f]/.test(decoded) && !decoded.slice(8).split('/').some(part => !part || part === '.' || part === '..'); }
    catch { return false; }
  }
  function localThumbnail(value) {
    if (typeof value !== 'string' || value.length > 1100 || !value.endsWith('?thumbnail=1')) return false;
    const file = value.slice(0, -12);
    try { const decoded = decodeURIComponent(file); return file.startsWith('/models/') && /\/(?:icon|thumbnail)\.png$/.test(decoded) && !/[\\:%?#\u0000-\u001f]/.test(decoded) && !decoded.slice(8).split('/').some(part => !part || part === '.' || part === '..'); }
    catch { return false; }
  }
  const keyOf = value => JSON.stringify([value.profileId, value.companionMode]);
  const baseOf = value => value.baseModelUrl !== undefined ? value.baseModelUrl : value.modelUrl;
  const fingerprint = value => JSON.stringify([value.profileId, baseOf(value), value.modelUrl, value.voiceId, value.parameterMap, value.backend]);
  const jsonPost = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  class CompanionAppearanceStudio {
    constructor(options) {
      this.options = options;
      this.element = options.element;
      this.document = this.element('studio-models').ownerDocument || root.document;
      this.models = []; this.selected = null; this.current = null; this.prior = null;
      this.operation = 0; this.inventory = 0; this.busy = false; this.disposed = false;
      this.libraryBlocked = false; this.runtimeBlocked = false; this.runtimeRevision = 0;
      this.lockedControls = null; this.busyOwner = null; this.needsRefresh = false;
      this.contextKey = keyOf(this.context());
      this.element('studio-search').addEventListener('input', () => this.renderCards());
      this.element('studio-refresh').addEventListener('click', () => { void this.refresh(); });
      this.element('studio-folder').addEventListener('click', () => { void this.chooseFolder(); });
      this.element('studio-runtime').addEventListener('click', () => { void this.locateRuntime(); });
      this.element('studio-use').addEventListener('click', () => { if (this.selected) void this.selectModel(this.selected.modelUrl).catch(() => {}); });
      this.element('studio-restore').addEventListener('click', () => { void this.restorePrior().catch(() => {}); });
      this.element('studio-folder').hidden = !root.gepettoDesktop;
      this.element('studio-runtime').hidden = !root.gepettoDesktop;
      this.element('studio-browser-note').hidden = Boolean(root.gepettoDesktop);
      void this.refresh(); void this.refreshRuntime();
    }
    context() { return { ...this.options.getContext() }; }
    valid(operation, context) { return !this.disposed && this.operation === operation && keyOf(context) === keyOf(this.context()); }
    blocked() { return this.libraryBlocked || this.runtimeBlocked; }
    status(message, kind = 'info') { if (this.disposed) return; const el = this.element('studio-status'); el.textContent = message; el.dataset.status = kind; }
    failure(message) { this.status(message, 'error'); return new Error(message); }
    lock(value) {
      this.busy = value;
      for (const id of ['studio-refresh', 'studio-search']) this.element(id).disabled = value || this.libraryBlocked;
      for (const id of ['studio-folder', 'studio-runtime']) this.element(id).disabled = value;
      this.element('studio-use').disabled = value || this.blocked() || !this.selected;
      this.element('studio-restore').disabled = value || this.blocked();
      if (value || this.blocked()) {
        if (!this.lockedControls) this.lockedControls = ['wardrobe-open', 'save-avatar-settings'].map(id => [this.element(id), this.element(id).disabled]);
        for (const [control] of this.lockedControls) control.disabled = true;
      } else if (this.lockedControls) {
        for (const [control, disabled] of this.lockedControls) control.disabled = disabled;
        this.lockedControls = null;
      }
      this.renderCards();
    }
    begin(operation) { this.busyOwner = operation; ++this.inventory; this.lock(true); }
    finish(operation) {
      if (this.busyOwner !== operation) return;
      this.busyOwner = null; this.lock(false);
      if (this.needsRefresh && !this.disposed) { this.needsRefresh = false; void this.refresh(); }
    }
    contextChanged() {
      const key = keyOf(this.context());
      if (key === this.contextKey) return;
      this.contextKey = key; ++this.operation; ++this.inventory;
      this.selected = null; this.prior = null; this.current = null;
      this.element('studio-restore').hidden = true;
      this.renderCards();
      if (this.busy) this.needsRefresh = true; else void this.refresh();
    }
    async refresh(internal = false) {
      if ((this.busy && !internal) || this.disposed || this.libraryBlocked) return false;
      const generation = ++this.inventory, context = this.context();
      this.status('Loading your local model library…');
      try {
        const [catalog, presentation] = await Promise.all([
          this.options.request('/api/appearance/models'),
          this.options.request(`/api/companion/presentation?companionMode=${encodeURIComponent(context.companionMode)}`),
        ]);
        if (this.disposed || generation !== this.inventory || keyOf(context) !== keyOf(this.context())) return false;
        this.models = (Array.isArray(catalog.models) ? catalog.models : []).filter(model => localModel(model.modelUrl)).slice(0, 200);
        if (presentation.profileId === context.profileId) this.current = baseOf(presentation);
        if (this.selected && !this.models.some(model => model.modelUrl === this.selected.modelUrl)) this.selected = null;
        this.renderCards();
        this.status(this.models.length ? `${this.models.length} local character${this.models.length === 1 ? '' : 's'}. Select a card, then choose Use this character.` : catalog.message || 'No exported models found. Choose an authorized export folder or its parent.');
        return true;
      } catch (error) { if (!this.disposed && generation === this.inventory && keyOf(context) === keyOf(this.context())) this.status(error.message || 'The local library could not be refreshed. Your saved character is unchanged.', 'error'); return false; }
    }
    renderCards(focusModelUrl) {
      const list = this.element('studio-models'); list.replaceChildren();
      const search = this.element('studio-search').value.trim().toLocaleLowerCase();
      let shown = 0, focusCard = null;
      for (const model of this.models) {
        const name = typeof model.label === 'string' ? model.label.replace(/\.model3\.json$/i, '').replace(/\s*\/\s*/g, ' · ') : 'Local character';
        if (search && !name.toLocaleLowerCase().includes(search)) continue;
        shown++;
        const card = this.document.createElement('button'); card.type = 'button'; card.className = 'character-card'; card.disabled = this.busy || this.blocked();
        const selected = this.selected?.modelUrl === model.modelUrl;
        card.setAttribute('aria-pressed', String(selected));
        const portrait = this.document.createElement('span'); portrait.className = 'character-portrait'; portrait.setAttribute('aria-hidden', 'true');
        if (localThumbnail(model.thumbnailUrl)) {
          const image = this.document.createElement('img'); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
          image.addEventListener('error', () => { image.hidden = true; }); image.src = model.thumbnailUrl; portrait.appendChild(image);
        }
        const label = this.document.createElement('strong'); label.textContent = name;
        const state = this.document.createElement('small'); state.textContent = selected ? 'Selected · not applied' : this.current === model.modelUrl ? 'Current character' : 'Local export';
        card.append(portrait, label, state);
        card.addEventListener('click', () => {
          if (this.busy || this.blocked() || this.disposed) return;
          ++this.operation;
          this.selected = { ...model };
          this.element('studio-selection').textContent = `${name} selected. Its static card is not a live preview.`;
          this.renderCards(model.modelUrl);
        });
        list.appendChild(card);
        if (model.modelUrl === focusModelUrl) focusCard = card;
      }
      this.element('studio-use').disabled = this.busy || this.blocked() || !this.selected;
      this.element('studio-no-results').hidden = shown > 0 || !this.models.length;
      if (focusCard) focusCard.focus();
    }
    async chooseFolder() {
      if (this.busy || this.disposed || !root.gepettoDesktop) return false;
      if (!root.confirm('Link an authorized local model folder? This replaces the current library root. A saved character or outfit outside the new root may become unavailable after restart. You can select the previous root again. Files are not copied or uploaded.')) return false;
      const context = this.context(), operation = ++this.operation;
      this.begin(operation);
      try {
        const result = await root.gepettoDesktop.chooseModelDirectory();
        if (!this.valid(operation, context)) {
          if (result?.applied) this.needsRefresh = true;
          else if (!result?.canceled) { this.libraryBlocked = true; this.status('The model folder has not been acknowledged. Restart or reauthorize a folder before changing character.', 'warning'); }
          return false;
        }
        if (result?.canceled) { this.status('Folder selection cancelled. Your library and character are unchanged.'); return false; }
        if (!result?.applied) { this.libraryBlocked = true; this.status('Folder saved, but the backend has not acknowledged it. Character changes are paused. Quit normally and reopen, or choose and authorize a folder again.', 'warning'); return false; }
        this.libraryBlocked = false; this.models = []; this.current = null; this.selected = null; this.prior = null; this.element('studio-restore').hidden = true;
        const refreshed = await this.refresh(true);
        if (this.valid(operation, context) && refreshed) this.status('Local folder linked. Choose a character below. Reauthorize the previous folder if you need to restore a character outside this root.');
        return refreshed;
      } catch (error) { if (this.valid(operation, context)) this.status(error.message || 'Folder authorization failed. Your saved selection is unchanged.', 'error'); return false; }
      finally { this.finish(operation); }
    }
    showRuntime(runtime) {
      if (this.disposed) return;
      if (runtime?.status === 'restart-required') this.runtimeBlocked = true;
      else if (runtime?.status === 'ready') this.runtimeBlocked = false;
      const labels = { ready: 'Ready', 'setup-needed': 'Setup needed', 'restart-required': 'Restart required', 'invalid-folder': 'Invalid folder' };
      this.element('runtime-badge').textContent = labels[runtime?.status] || 'Setup needed';
      this.element('runtime-message').textContent = runtime?.message || 'Desktop: locate a complete prepared Cubism runtime. Browser: prepare it using the source setup command.';
      this.element('runtime-command').textContent = runtime?.setupCommand || '';
      this.element('runtime-command').hidden = !runtime?.setupCommand;
      this.lock(this.busy);
    }
    async refreshRuntime() {
      const revision = ++this.runtimeRevision;
      if (!root.gepettoDesktop) { this.showRuntime(null); return; }
      try { const state = await root.gepettoDesktop.getState(); if (!this.disposed && revision === this.runtimeRevision) this.showRuntime(state.runtime); }
      catch { if (!this.disposed && revision === this.runtimeRevision) this.showRuntime({ status: 'invalid-folder', message: 'Runtime status could not be read. Reopen Desktop setup and try again.' }); }
    }
    async locateRuntime() {
      if (this.busy || this.disposed || !root.gepettoDesktop) return false;
      const context = this.context(), operation = ++this.operation;
      ++this.runtimeRevision; this.begin(operation);
      try {
        const result = await root.gepettoDesktop.chooseRuntimeDirectory();
        if (!this.valid(operation, context)) { if (!this.disposed && !result?.canceled) await this.refreshRuntime(); return false; }
        if (result?.canceled) { this.status('Runtime selection cancelled. Existing settings are unchanged.'); return false; }
        if (result?.runtime) this.showRuntime(result.runtime); else await this.refreshRuntime();
        if (!this.valid(operation, context)) return false;
        this.status(this.element('runtime-message').textContent, this.runtimeBlocked ? 'warning' : result?.applied ? 'info' : 'error');
        return Boolean(result?.applied);
      } catch (error) { if (this.valid(operation, context)) { this.showRuntime({ status: 'invalid-folder', message: error.message || 'Choose a complete prepared runtime folder.' }); this.status(this.element('runtime-message').textContent, 'error'); } return false; }
      finally { this.finish(operation); }
    }
    async selectModel(modelUrl, options = {}) {
      const context = this.context(), operation = this.operation;
      if (options.companionMode && options.companionMode !== context.companionMode) throw this.failure('The working mode changed. Choose the character again.');
      if (!this.models.some(model => model.modelUrl === modelUrl)) await this.refresh();
      if (!this.valid(operation, context)) return { status: 'stale' };
      if (!this.models.some(model => model.modelUrl === modelUrl)) throw this.failure('Choose a character from the current authorized library.');
      return this.commit({ modelUrl }, false);
    }
    async saveAdvanced(selection) { return this.commit(selection, true); }
    async commit(patch, advanced, expected) {
      if (this.busy) throw this.failure('Wait for the current appearance change to finish.');
      if (this.disposed) throw this.failure('The appearance workspace is closed.');
      if (this.blocked()) throw this.failure(this.libraryBlocked ? 'The model folder has not been acknowledged. Restart or reauthorize a folder before changing character.' : 'The Cubism runtime changed. Quit normally and reopen before changing character.');
      if (patch.modelUrl !== null && !localModel(patch.modelUrl)) throw this.failure('Choose a character card instead of pasting a Windows path. Advanced accepts only /models/...model3.json URLs.');
      if (!advanced && this.options.getIdle && !this.options.getIdle()) { this.status('Finish or interrupt the current interaction before changing character.', 'warning'); return { status: 'cancelled' }; }
      const context = this.context(), operation = ++this.operation;
      if (advanced && (patch.profileId !== context.profileId || patch.companionMode !== context.companionMode)) throw this.failure('The companion or working mode changed. Review the appearance settings again.');
      const isCurrent = () => this.valid(operation, context);
      let removedOutfit = false, unequipped;
      this.begin(operation); this.prior = null; this.element('studio-restore').hidden = true;
      try {
        await this.options.beforeChange?.(); if (!isCurrent()) return { status: 'stale' };
        const prior = await this.options.request(`/api/companion/presentation?companionMode=${encodeURIComponent(context.companionMode)}`);
        if (!isCurrent() || prior.profileId !== context.profileId) return { status: 'stale' };
        if (expected && fingerprint(prior) !== expected) throw new Error('Appearance settings changed since the failed load. Refresh before choosing a character.');
        if (baseOf(prior) !== patch.modelUrl) {
          const wardrobe = await this.options.request(`/api/wardrobe?companionMode=${encodeURIComponent(context.companionMode)}`);
          if (!isCurrent() || (wardrobe.profileId && wardrobe.profileId !== context.profileId)) return { status: 'stale' };
          if (wardrobe.equippedId || prior.modelUrl !== baseOf(prior)) {
            if (!root.confirm('This character changes the wardrobe base. Unequip the current outfit and use this character? Your outfit files and inventory are kept.')) { this.status('Character change cancelled. Your outfit and character are unchanged.'); return { status: 'cancelled' }; }
            const latest = await this.options.request(`/api/companion/presentation?companionMode=${encodeURIComponent(context.companionMode)}`);
            if (!isCurrent()) return { status: 'stale' };
            if (fingerprint(latest) !== fingerprint(prior)) throw new Error('Appearance settings changed while the outfit decision was open. Refresh and try again.');
            const result = await this.options.request('/api/wardrobe/equip', jsonPost({ profileId: context.profileId, companionMode: context.companionMode, variantId: null }));
            removedOutfit = true; unequipped = result.presentation;
            if (!isCurrent()) return { status: 'stale' };
          }
        }
        const latest = await this.options.request(`/api/companion/presentation?companionMode=${encodeURIComponent(context.companionMode)}`);
        if (!isCurrent()) return { status: 'stale' };
        if (fingerprint(latest) !== fingerprint(unequipped || prior)) throw new Error('Appearance settings changed before this selection could be saved. Refresh and try again.');
        const body = { profileId: context.profileId, companionMode: context.companionMode, modelUrl: patch.modelUrl };
        if (advanced) { body.voiceId = patch.voiceId; body.parameterMap = patch.parameterMap; }
        const saved = await this.options.request('/api/companion/presentation', jsonPost(body));
        if (!isCurrent() || saved.profileId !== context.profileId) return { status: 'stale' };
        this.current = baseOf(saved);
        let rendered = false;
        try { rendered = await this.options.render(saved, { isCurrent }); } catch { /* A saved choice needs an explicit recovery action, never an automatic write. */ }
        if (!isCurrent()) return { status: 'stale' };
        if (saved.modelUrl === null) {
          this.status('Appearance override cleared. No character is configured; your companion workspace is still available.', 'empty');
          return { status: 'empty' };
        }
        const changedBase = baseOf(prior) !== baseOf(saved);
        if (changedBase) {
          this.prior = { context, modelUrl: baseOf(prior), expected: fingerprint(saved) };
          this.element('studio-restore').hidden = false;
        }
        if (rendered !== true) {
          this.status(`Selection saved, but rendering failed. Check runtime/rig diagnostics${changedBase ? ' or explicitly restore the prior character' : ''}. No automatic rollback was written.`, 'error');
          return { status: 'saved-render-failed' };
        }
        this.status(`Selection saved. Model resources loaded; check the avatar canvas and rig diagnostics.${removedOutfit ? ' The previous outfit was explicitly unequipped.' : ''}${advanced ? ' Identity and permissions are unchanged.' : ' Voice, identity and permissions are unchanged.'}`);
        return { status: 'ready' };
      } catch (error) {
        if (isCurrent()) {
          if (removedOutfit && unequipped) {
            try {
              const latest = await this.options.request(`/api/companion/presentation?companionMode=${encodeURIComponent(context.companionMode)}`);
              if (isCurrent() && fingerprint(latest) === fingerprint(unequipped)) await this.options.render(latest, { isCurrent });
            } catch { /* Leave a newer or unconfirmed saved appearance untouched. */ }
          }
          if (isCurrent()) this.status(`${removedOutfit ? 'The outfit was unequipped as approved. ' : ''}${error.message || 'The character could not be changed.'}`, 'error');
        }
        throw error;
      } finally { this.finish(operation); }
    }
    async restorePrior() {
      const prior = this.prior;
      if (!prior || this.busy) return false;
      if (keyOf(prior.context) !== keyOf(this.context())) throw this.failure('The companion or mode changed. Choose a character again.');
      if (prior.modelUrl !== null && !this.models.some(model => model.modelUrl === prior.modelUrl)) throw this.failure('The prior character is outside this library. Reauthorize its previous model folder first.');
      return this.commit({ modelUrl: prior.modelUrl }, false, prior.expected);
    }
    dispose() { this.disposed = true; ++this.operation; ++this.inventory; ++this.runtimeRevision; this.busyOwner = null; this.lock(false); }
  }
  root.CompanionAppearanceStudio = CompanionAppearanceStudio;
  if (typeof module !== 'undefined' && module.exports) module.exports = { CompanionAppearanceStudio, localModel, localThumbnail };
})(typeof window !== 'undefined' ? window : globalThis);
