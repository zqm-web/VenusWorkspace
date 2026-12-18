// ── Init — runs after all other scripts are loaded ───────────────────────────
document.getElementById('init-time').textContent = now();
buildCatChips();
buildCapList();
selCapByName('Transport Info');

// Restore provider selection and key
(function initProvider() {
  const saved = panelSettings.getItem('venus_provider') || 'anthropic';
  const sel = document.getElementById('api-provider');
  if (sel) sel.value = saved;
  const prov = getCurrentProvider();
  const key = panelSettings.getItem('venus_apikey_' + prov.id) || '';
  const keyEl = document.getElementById('api-key');
  if (keyEl) { keyEl.value = key; keyEl.placeholder = prov.keyHint || 'API Key...'; }
  updateApiStatus();
})();
