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
      async function refresh() {
        const state = await window.gepettoDesktop.getState();
        document.getElementById('desktop-credential-status').textContent = `OpenAI: ${state.credentials?.openai ? 'saved' : 'optional, not configured'} · TypeCast voice: ${state.credentials?.typecast ? 'saved' : 'optional, not configured'}`;
        if (state.warning) status.textContent = state.warning;
        document.getElementById('desktop-asset-status').textContent = state.runtime?.message || 'Link your local folders in Appearance Studio. You can return here later.';
        const command = document.getElementById('setup-runtime-command');
        command.textContent = state.runtime?.setupCommand || '';
        command.hidden = !state.runtime?.setupCommand;
        await controls.appearance?.refreshRuntime();
      }
      function open() {
        document.getElementById('setup-companion-mode').value = document.getElementById('companion-mode').value;
        document.getElementById('setup-memory').checked = controls.getConsent().memory;
        document.getElementById('setup-cloud').checked = !controls.getConsent().localFirst;
        dialog.showModal(); refresh().catch(error => { status.textContent = error.message; });
      }
      document.getElementById('desktop-setup-open').addEventListener('click', open);
      for (const [id, method] of [
        ['setup-models', 'chooseFolder'],
        ['setup-runtime', 'locateRuntime'],
      ]) {
        document.getElementById(id).addEventListener('click', async () => {
          try {
            if (!controls.appearance) throw new Error('Appearance Studio is still loading. Try again shortly.');
            await controls.appearance[method]();
            status.textContent = document.getElementById('studio-status').textContent;
            await refresh();
          } catch (error) { status.textContent = error.message; }
        });
      }
      document.getElementById('setup-studio').addEventListener('click', () => {
        dialog.close();
        document.querySelector('[data-open-panel="avatar"]').click();
      });
      document.getElementById('setup-import').addEventListener('click', async () => {
        try {
          const result = await window.gepettoDesktop.chooseMigrationDirectory();
          status.textContent = result?.canceled ? 'No changes made.' : `Import: ${result.copied.length} copied, ${result.skipped.length} already present. Original files were kept.`;
          if (!result?.canceled) { await controls.reloadProfile(); await controls.reloadPresentation(); await controls.appearance?.refresh(); }
          await refresh();
        } catch (error) { status.textContent = error.message; }
      });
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
