/* Desktop onboarding contains no session secret or readable provider credentials. */
(function () {
  'use strict';
  let queue = Promise.resolve();
  let initialized = false;
  let settings;
  async function request(options) {
    const response = await fetch('/api/desktop/settings', options);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not save desktop settings.');
    return payload;
  }
  window.CompanionDesktop = {
    pending: () => queue,
    save(consent, companionMode) {
      if (!window.gepettoDesktop || !initialized) return Promise.resolve();
      const value = { consent: { ...consent, study: false }, companionMode };
      queue = queue.catch(() => {}).then(() => request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }));
      queue.catch(() => { document.getElementById('desktop-save-status').textContent = 'Settings could not be saved. Reopen Desktop setup and try again.'; });
      return queue;
    },
    async initialize(controls) {
      if (!window.gepettoDesktop) return;
      settings = await request();
      document.querySelectorAll('[data-privacy]').forEach(input => { input.checked = input.dataset.privacy !== 'study' && settings.consent[input.dataset.privacy] === true; });
      controls.setActiveMode(settings.companionMode);
      initialized = true;
      const dialog = document.getElementById('desktop-setup');
      const status = document.getElementById('desktop-save-status');
      document.getElementById('desktop-setup-open').hidden = false;
      async function refreshModels() {
        const payload = await (await fetch('/api/desktop/models')).json();
        const select = document.getElementById('setup-model');
        select.replaceChildren(new Option('Keep current appearance', ''));
        for (const model of payload.models || []) select.appendChild(new Option(model.label, model.modelUrl));
      }
      async function refresh() {
        const state = await window.gepettoDesktop.getState();
        document.getElementById('desktop-credential-status').textContent = `OpenAI: ${state.credentials?.openai ? 'saved' : 'optional, not configured'} · TypeCast voice: ${state.credentials?.typecast ? 'saved' : 'optional, not configured'}`;
        if (state.warning) status.textContent = state.warning;
        document.getElementById('desktop-asset-status').textContent = 'Local models and runtime stay in the folders you authorize. You can choose them now or return here later.';
        await refreshModels();
      }
      function open() {
        document.getElementById('setup-companion-mode').value = document.getElementById('companion-mode').value;
        document.getElementById('setup-memory').checked = controls.getConsent().memory;
        document.getElementById('setup-cloud').checked = !controls.getConsent().localFirst;
        dialog.showModal(); refresh().catch(error => { status.textContent = error.message; });
      }
      document.getElementById('desktop-setup-open').addEventListener('click', open);
      for (const [id, method, success] of [
        ['setup-models', 'chooseModelDirectory', 'Model folder authorized. Choose a model in Appearance & voice.'],
        ['setup-runtime', 'chooseRuntimeDirectory', 'Local Cubism runtime authorized. Close and reopen Gepetto to use a different runtime version.'],
        ['setup-import', 'chooseMigrationDirectory', 'Existing data import finished. Original files were kept.'],
      ]) {
        document.getElementById(id).addEventListener('click', async () => {
          try {
            const result = await window.gepettoDesktop[method]();
            status.textContent = result?.canceled ? 'No changes made.' : method === 'chooseMigrationDirectory' ? `Import: ${result.copied.length} copied, ${result.skipped.length} already present. Original files were kept.` : success;
            if (method === 'chooseMigrationDirectory' && !result?.canceled) await controls.reloadProfile();
            if (method === 'chooseModelDirectory' && !result?.canceled) await refreshModels();
            await controls.reloadPresentation();
          } catch (error) { status.textContent = error.message; }
        });
      }
      document.getElementById('setup-finish').addEventListener('click', async () => {
        const finish = document.getElementById('setup-finish'); finish.disabled = true;
        try {
          const openai = document.getElementById('setup-openai');
          const typecast = document.getElementById('setup-typecast');
          const credentials = {};
          if (openai.value.trim()) credentials.openai = openai.value.trim();
          if (typecast.value.trim()) credentials.typecast = typecast.value.trim();
          if (Object.keys(credentials).length) {
            if (!controls.isIdle()) throw new Error('Finish or interrupt the current interaction before changing cloud credentials.');
            const saved = await window.gepettoDesktop.saveCredentials(credentials);
            if (saved.restartRequired) throw new Error('Credentials were saved securely. Close and reopen Gepetto after the current interaction to use them.');
          }
          openai.value = ''; typecast.value = '';
          const consent = { ...controls.getConsent(), memory: document.getElementById('setup-memory').checked, localFirst: !document.getElementById('setup-cloud').checked };
          const companionMode = document.getElementById('setup-companion-mode').value;
          if (document.getElementById('setup-companion').value === 'create') await controls.createCompanion();
          const model = document.getElementById('setup-model').value;
          if (model) await controls.selectModel(model, companionMode);
          await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ complete: true, consent: { ...consent, study: false }, companionMode }) });
          document.querySelectorAll('[data-privacy]').forEach(input => { input.checked = consent[input.dataset.privacy] === true; });
          controls.setActiveMode(companionMode);
          await controls.reloadPresentation();
          dialog.close();
        } catch (error) { status.textContent = error.message; }
        finally { finish.disabled = false; }
      });
      if (!settings.complete) open();
    },
  };
})();
