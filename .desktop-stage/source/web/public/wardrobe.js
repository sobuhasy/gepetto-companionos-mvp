/* Local wardrobe controls. Rendering and persistence stay with the existing app. */
(function (root) {
  'use strict';

  function localPreviewImage(value) {
    if (typeof value !== 'string' || !value.startsWith('/models/') || !value.toLowerCase().endsWith('.png')) return null;
    try {
      const decoded = decodeURIComponent(value);
      if (/[\\:%?#\u0000-\u001f]/.test(decoded) || decoded.slice(8).split('/').some(part => !part || part === '.' || part === '..')) return null;
      return value;
    } catch { return null; }
  }

  const sameContext = (left, right) => left.profileId === right.profileId && left.companionMode === right.companionMode;

  class CompanionWardrobe {
    constructor(options) {
      this.options = options;
      this.button = options.button;
      this.panel = options.panel;
      this.document = this.panel.ownerDocument || root.document;
      this.itemsElement = this.panel.querySelector('#wardrobe-items');
      this.currentElement = this.panel.querySelector('#wardrobe-current');
      this.statusElement = this.panel.querySelector('#wardrobe-status');
      this.closeButton = this.panel.querySelector('#wardrobe-close');
      if (!this.itemsElement || !this.currentElement || !this.statusElement || !this.closeButton) throw new Error('The wardrobe panel is incomplete.');
      this.generation = 0;
      this.opened = false;
      this.disposed = false;
      this.busy = false;
      this.catalog = null;
      this.previewedId = null;
      this.previewLoaded = false;
      this.dirtyPreview = false;
      this.rendering = null;
      this.persistence = null;
      this.lastContext = this.snapshot();
      this.listeners = [];
      this.listen(this.button, 'click', () => { void this.open(); });
      this.listen(this.closeButton, 'click', () => { void this.close(); });
      this.listen(this.panel, 'cancel', event => { event.preventDefault(); void this.close(); });
      this.listen(this.panel, 'close', () => { if (this.opened) void this.close(); });
    }

    listen(element, event, listener) {
      element.addEventListener(event, listener);
      this.listeners.push([element, event, listener]);
    }

    snapshot() {
      const value = this.options.getContext() || {};
      return { profileId: value.profileId || '', companionMode: value.companionMode || 'productivity' };
    }

    valid(generation, context, requireOpen = true) {
      return !this.disposed && this.generation === generation && (!requireOpen || this.opened) && sameContext(context, this.snapshot());
    }

    status(message, kind = 'info') {
      this.statusElement.textContent = message;
      this.statusElement.dataset.status = kind;
    }

    report(error, fallback) {
      const message = error && typeof error.message === 'string' ? error.message : fallback;
      this.status(message || 'The local outfit could not be loaded.', 'error');
      if (this.options.onError) this.options.onError(error instanceof Error ? error : new Error(message));
    }

    // Called before the app loads a changed profile/mode. Old callbacks must not
    // restore a previous companion over the app's newer renderer operation.
    contextChanged() {
      const context = this.snapshot();
      if (sameContext(context, this.lastContext)) return false;
      this.lastContext = context;
      this.invalidate();
      return true;
    }

    invalidate() {
      ++this.generation;
      this.opened = false;
      this.busy = false;
      this.catalog = null;
      this.previewedId = null;
      this.previewLoaded = false;
      this.dirtyPreview = false;
      this.rendering = null;
      this.persistence = null;
      this.button.setAttribute('aria-expanded', 'false');
      if (this.panel.open) this.panel.close();
      this.itemsElement.replaceChildren();
    }

    async open() {
      if (this.disposed) return false;
      this.contextChanged();
      this.opened = true;
      this.button.setAttribute('aria-expanded', 'true');
      if (!this.panel.open) this.panel.showModal();
      return this.refresh();
    }

    async refresh() {
      if (this.disposed || !this.opened) return false;
      const context = this.snapshot();
      const generation = ++this.generation;
      this.busy = true;
      this.status('Finding compatible local outfits…');
      this.render();
      try {
        const catalog = await this.options.fetchJson(`/api/wardrobe?companionMode=${encodeURIComponent(context.companionMode)}`);
        if (!this.valid(generation, context)) return false;
        this.catalog = catalog;
        this.busy = false;
        this.currentElement.textContent = `Equipped: ${catalog.currentName || 'Original companion appearance'}`;
        this.status(catalog.notice || 'Preview an outfit, then equip it when you are ready.');
        this.render();
        return true;
      } catch (error) {
        if (this.valid(generation, context)) { this.busy = false; this.report(error, 'The local wardrobe is unavailable.'); this.render(); }
        return false;
      }
    }

    create(tag, className, text) {
      const element = this.document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    }

    action(label, action, variantId, disabled) {
      const button = this.create('button', 'secondary-btn', label);
      button.type = 'button';
      button.disabled = disabled;
      button.dataset.wardrobeAction = action;
      button.dataset.variantId = variantId === null ? '' : variantId;
      button.addEventListener('click', () => {
        if (button.disabled) return;
        if (action === 'preview') void this.previewVariant(variantId);
        else void this.equipVariant(variantId);
      });
      return button;
    }

    render() {
      this.itemsElement.replaceChildren();
      if (!this.catalog) return;
      const base = this.create('article', 'wardrobe-card wardrobe-base');
      base.appendChild(this.create('h3', '', 'Original companion appearance'));
      base.appendChild(this.create('p', 'muted', 'Use the appearance saved before this outfit pack.'));
      base.appendChild(this.action('Restore original', 'equip', null, this.busy || (!this.catalog.equippedId && !this.dirtyPreview)));
      this.itemsElement.appendChild(base);
      const items = Array.isArray(this.catalog.items) ? this.catalog.items : [];
      if (!items.length) this.itemsElement.appendChild(this.create('p', 'muted', 'No compatible local outfits are installed for this companion.'));
      for (const item of items) {
        const available = item.available === true && item.license?.verified === true;
        const card = this.create('article', 'wardrobe-card');
        card.dataset.variantId = item.id;
        const imageUrl = localPreviewImage(item.preview?.image || item.preview?.imageUrl);
        if (imageUrl) {
          const image = this.create('img', 'wardrobe-preview');
          image.src = imageUrl;
          image.alt = item.preview?.alt || `${item.name} outfit preview`;
          image.loading = 'lazy';
          card.appendChild(image);
        }
        card.appendChild(this.create('h3', '', item.name || 'Local outfit'));
        const equipped = this.catalog.equippedId === item.id;
        card.dataset.equipped = String(equipped);
        card.appendChild(this.create('p', 'muted', `${equipped ? 'Currently equipped · ' : ''}Artist: ${item.author?.name || 'Attribution unavailable'} · License: ${item.license?.name || 'License unavailable'}`));
        if (item.author?.url) card.appendChild(this.create('p', 'wardrobe-attribution', `Artist: ${item.author.url}`));
        if (item.license?.url) card.appendChild(this.create('p', 'wardrobe-attribution', `License: ${item.license.url}`));
        if (!available) card.appendChild(this.create('p', 'muted', item.reason || 'This outfit is unavailable or has not been authorized.'));
        const actions = this.create('div', 'wardrobe-actions');
        actions.appendChild(this.action(this.previewLoaded && this.previewedId === item.id ? 'Previewing' : 'Preview', 'preview', item.id, this.busy || !available));
        actions.appendChild(this.action(equipped ? 'Equipped' : 'Equip outfit', 'equip', item.id,
          this.busy || !available || equipped || !this.previewLoaded || this.previewedId !== item.id));
        card.appendChild(actions);
        this.itemsElement.appendChild(card);
      }
    }

    async restoreFor(generation, context, requireOpen = true) {
      if (!this.valid(generation, context, requireOpen)) return false;
      await this.options.restore();
      return this.valid(generation, context, requireOpen);
    }

    async previewVariant(variantId) {
      if (!this.opened || this.disposed || !this.catalog) return false;
      const item = this.catalog.items?.find(entry => entry.id === variantId);
      if (!item || item.available !== true || item.license?.verified !== true) return false;
      const context = this.snapshot();
      const generation = ++this.generation;
      this.busy = true;
      this.previewedId = null;
      this.previewLoaded = false;
      this.status(`Loading ${item.name} for preview…`);
      this.render();
      try {
        const result = await this.options.fetchJson('/api/wardrobe/preview', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ variantId, ...context }),
        });
        if (!this.valid(generation, context)) return false;
        this.dirtyPreview = true;
        const rendering = Promise.resolve(this.options.preview(result.presentation));
        this.rendering = rendering;
        let loaded;
        try { loaded = await rendering; }
        finally { if (this.rendering === rendering) this.rendering = null; }
        if (!this.valid(generation, context)) return false;
        if (loaded !== true) throw new Error('This outfit could not be rendered. Your saved appearance has been restored.');
        this.previewedId = variantId;
        this.previewLoaded = true;
        this.status(`Previewing ${item.name}. Equip it to keep this appearance.`);
        return true;
      } catch (error) {
        if (!this.valid(generation, context)) return false;
        this.previewedId = null;
        this.previewLoaded = false;
        try { await this.restoreFor(generation, context); } catch { /* Report the original outfit failure. */ }
        if (this.valid(generation, context)) { this.dirtyPreview = false; this.report(error, 'This outfit is unavailable. Your saved appearance has been restored.'); }
        return false;
      } finally {
        if (this.valid(generation, context)) { this.busy = false; this.render(); }
      }
    }

    async equipVariant(variantId) {
      if (!this.opened || this.disposed || this.busy || !this.catalog) return false;
      if (variantId !== null && (!this.previewLoaded || this.previewedId !== variantId)) return false;
      const context = this.snapshot();
      const generation = ++this.generation;
      this.busy = true;
      this.status(variantId === null ? 'Restoring your original appearance…' : 'Equipping the previewed outfit…');
      this.render();
      try {
        const persistence = Promise.resolve(this.options.fetchJson('/api/wardrobe/equip', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ variantId, ...context }),
        }));
        this.persistence = persistence;
        let result;
        try { result = await persistence; }
        finally { if (this.persistence === persistence) this.persistence = null; }
        if (!this.valid(generation, context)) return false;
        if (variantId === null) await this.restoreFor(generation, context);
        else await this.options.equip(result.presentation);
        if (!this.valid(generation, context)) return false;
        this.dirtyPreview = false;
        this.previewedId = null;
        this.previewLoaded = false;
        this.busy = false;
        await this.refresh();
        if (this.opened && sameContext(context, this.snapshot())) this.status(variantId === null ? 'Your original companion appearance is equipped.' : 'Outfit equipped. Your companion is ready.');
        return true;
      } catch (error) {
        if (this.valid(generation, context)) {
          try { await this.restoreFor(generation, context); } catch { /* Keep the actionable persistence error. */ }
          if (this.valid(generation, context)) { this.dirtyPreview = false; this.previewLoaded = false; this.previewedId = null; this.report(error, 'The outfit could not be equipped.'); }
        }
        return false;
      } finally {
        if (this.valid(generation, context)) { this.busy = false; this.render(); }
      }
    }

    async close() {
      if (!this.opened || this.disposed) return false;
      const context = this.snapshot();
      const generation = ++this.generation;
      const dirty = this.dirtyPreview;
      const rendering = this.rendering;
      const persistence = this.persistence;
      this.opened = false;
      this.busy = false;
      this.previewLoaded = false;
      this.previewedId = null;
      this.button.setAttribute('aria-expanded', 'false');
      if (this.panel.open) this.panel.close();
      if (dirty || persistence) {
        try {
          // An explicit equip may still commit after the dialog is dismissed.
          // Read the saved appearance only after that write has settled.
          if (persistence) await persistence.catch(() => undefined);
          await this.restoreFor(generation, context, false);
          // A pending renderer may finish after dismissal. Restore once more
          // only while this exact closed context still owns the operation.
          if (rendering) { await rendering.catch(() => undefined); await this.restoreFor(generation, context, false); }
          if (this.valid(generation, context, false)) this.dirtyPreview = false;
        } catch (error) { if (this.valid(generation, context, false)) this.report(error, 'Your saved appearance could not be restored.'); }
      }
      return true;
    }

    async dispose() {
      await this.close();
      this.disposed = true;
      ++this.generation;
      for (const [element, event, listener] of this.listeners) element.removeEventListener(event, listener);
      this.listeners = [];
    }
  }

  root.CompanionWardrobe = CompanionWardrobe;
  if (typeof module !== 'undefined' && module.exports) module.exports = { CompanionWardrobe, localPreviewImage };
})(typeof window !== 'undefined' ? window : globalThis);
