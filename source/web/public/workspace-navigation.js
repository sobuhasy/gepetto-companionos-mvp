/* Settings only change panel visibility. The companion workspace stays mounted. */
(() => {
  const drawer = document.getElementById('settings-drawer');
  const menuButton = document.getElementById('menu-button');
  const closeButton = document.getElementById('close-settings');
  if (!drawer || !menuButton || !closeButton) return;

  const navigation = drawer.querySelector('.settings-nav');
  const content = drawer.querySelector('.settings-content');
  const buttons = Array.from(drawer.querySelectorAll('[data-panel]'));
  const panels = Array.from(drawer.querySelectorAll('.settings-panel'));
  const panelIds = new Set(panels.map(panel => panel.id));
  let selectedPanel = panels.find(panel => !panel.hidden)?.id || panels[0]?.id;
  let returnFocus = null;

  function selectPanel(panelId) {
    if (!panelIds.has(panelId)) return false;
    if (selectedPanel !== panelId && content) content.scrollTop = 0;
    selectedPanel = panelId;
    for (const panel of panels) panel.hidden = panel.id !== panelId;
    for (const button of buttons) {
      if (button.dataset.panel === panelId) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    return true;
  }

  function finishClose() {
    menuButton.setAttribute('aria-expanded', 'false');
    const opener = returnFocus;
    returnFocus = null;
    if (opener?.isConnected !== false && !opener?.disabled) opener?.focus();
  }

  function openSettings(panelId) {
    selectPanel(panelId || selectedPanel);
    if (!drawer.open) {
      const activeElement = document.activeElement;
      returnFocus = activeElement && !drawer.contains(activeElement) ? activeElement : menuButton;
      drawer.showModal();
    }
    menuButton.setAttribute('aria-expanded', 'true');
    buttons.find(button => button.dataset.panel === selectedPanel)?.focus();
  }

  function closeSettings() {
    if (!drawer.open) return;
    drawer.close();
    // Restore synchronously so a caller may then deliberately focus the composer.
    // The native close event also handles the browser's Escape dismissal.
    finishClose();
  }

  menuButton.addEventListener('click', () => openSettings());
  closeButton.addEventListener('click', closeSettings);
  drawer.addEventListener('close', () => {
    if (!drawer.open) finishClose();
  });
  drawer.addEventListener('click', event => {
    if (event.target !== drawer) return;
    const bounds = drawer.getBoundingClientRect();
    const outside = event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom;
    if (outside) closeSettings();
  });

  for (const button of buttons) {
    button.addEventListener('click', () => selectPanel(button.dataset.panel));
  }
  // These are ordinary buttons, so every item remains reachable with Tab.
  // Arrow keys offer a shortcut without introducing incomplete tab semantics.
  navigation?.addEventListener('keydown', event => {
    const index = buttons.indexOf(event.target);
    if (index === -1) return;
    let nextIndex;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % buttons.length;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = (index + buttons.length - 1) % buttons.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = buttons.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const button = buttons[nextIndex];
    selectPanel(button.dataset.panel);
    button.focus();
  });
  for (const button of document.querySelectorAll('[data-open-panel]')) {
    button.addEventListener('click', () => openSettings(button.dataset.openPanel));
  }

  for (const link of document.querySelectorAll('[data-workspace-home]')) {
    link.addEventListener('click', event => {
      event.preventDefault();
      document.getElementById('home')?.scrollIntoView({ block: 'start' });
      document.getElementById('presence-name')?.focus({ preventScroll: true });
    });
  }
  document.getElementById('conversation-shortcut')?.addEventListener('click', event => {
    event.preventDefault();
    document.getElementById('prompt')?.focus();
  });

  function openHashPanel() {
    let panelId;
    try { panelId = decodeURIComponent(window.location.hash.slice(1)); }
    catch { return; }
    if (panelIds.has(panelId)) openSettings(panelId);
  }
  selectPanel(selectedPanel);
  window.companionWorkspace = { openSettings, closeSettings };
  window.addEventListener('hashchange', openHashPanel);
  openHashPanel();
})();

(() => {
  const shell = document.getElementById('home');
  const toggle = document.getElementById('sidebar-toggle');
  if (!shell || !toggle) return;

  const storageKey = 'gepetto.workspace.sidebar-collapsed';
  const desktop = window.gepettoDesktop;
  let collapsed = false;
  let toggled = false;
  let pendingSave = Promise.resolve();

  function applyPreference(value) {
    collapsed = value;
    shell.toggleAttribute('data-sidebar-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  try { applyPreference(window.localStorage.getItem(storageKey) === 'true'); }
  catch { applyPreference(false); }

  desktop?.getSidebarCollapsed?.().then(value => {
    if (!toggled && typeof value === 'boolean') applyPreference(value);
  }).catch(() => {});

  toggle.addEventListener('click', () => {
    toggled = true;
    const value = !collapsed;
    applyPreference(value);
    try { window.localStorage.setItem(storageKey, String(value)); } catch {}
    if (desktop?.setSidebarCollapsed) {
      pendingSave = pendingSave.then(() => desktop.setSidebarCollapsed(value)).catch(() => {});
    }
  });
})();

(() => {
  const duration = document.getElementById('focus-duration');
  const time = document.getElementById('focus-time');
  const toggle = document.getElementById('focus-toggle');
  const reset = document.getElementById('focus-reset');
  const feedback = document.getElementById('focus-feedback');
  if (!duration || !time || !toggle || !reset || !feedback) return;

  const label = toggle.querySelector('.focus-dial-label');
  const storageKey = 'gepetto.workspace.focus-timer';
  const durations = Array.from(duration.options, option => Number(option.value) * 60_000);
  let total = Number(duration.value) * 60_000;
  let remaining = total;
  let endsAt = null;
  let interval = null;

  // Store the deadline so time stays correct while the window is suspended or reloaded.
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey));
    if (saved && durations.includes(saved.total) && Number.isFinite(saved.remaining)
      && saved.remaining >= 0 && saved.remaining <= saved.total
      && (saved.endsAt === null || Number.isFinite(saved.endsAt))) {
      ({ total, remaining, endsAt } = saved);
      duration.value = String(total / 60_000);
    }
  } catch {}

  function save() {
    try { window.sessionStorage.setItem(storageKey, JSON.stringify({ total, remaining, endsAt })); }
    catch {}
  }

  function timeLeft() {
    return endsAt === null ? remaining : Math.min(total, Math.max(0, endsAt - Date.now()));
  }

  function render() {
    const left = timeLeft();
    if (endsAt !== null && left === 0) {
      remaining = 0;
      endsAt = null;
      save();
    }

    const seconds = Math.ceil(left / 1000);
    const display = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    if (time.textContent !== display) time.textContent = display;
    toggle.style.setProperty('--focus-progress', `${(1 - left / total) * 100}%`);

    const running = endsAt !== null;
    const paused = !running && left > 0 && left < total;
    const action = running ? 'Pause' : paused ? 'Resume' : 'Start';
    if (label.textContent !== action) {
      label.textContent = action;
      toggle.setAttribute('aria-label', `${action} focus timer`);
    }
    duration.disabled = running;
    const status = running ? 'Focus session in progress' : left === 0 ? 'Focus session complete' : paused ? 'Paused' : '';
    if (feedback.textContent !== status) feedback.textContent = status;

    if (running && interval === null) interval = window.setInterval(render, 250);
    if (!running && interval !== null) {
      window.clearInterval(interval);
      interval = null;
    }
  }

  function resetTimer() {
    total = Number(duration.value) * 60_000;
    remaining = total;
    endsAt = null;
    save();
    render();
  }

  toggle.addEventListener('click', () => {
    if (endsAt === null) {
      if (remaining === 0) remaining = total;
      endsAt = Date.now() + remaining;
    } else {
      remaining = timeLeft();
      endsAt = null;
    }
    save();
    render();
  });
  reset.addEventListener('click', resetTimer);
  duration.addEventListener('change', resetTimer);
  document.addEventListener('visibilitychange', render);
  render();
})();
