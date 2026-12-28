// Antes da pintura: ?tema=light|dark (não grava), depois a escolha gravada, depois o aparelho (só pelo CSS).
(function () {
  var t = null;
  try { t = new URLSearchParams(location.search).get('tema'); } catch (e) {}
  if (t !== 'light' && t !== 'dark') { try { t = localStorage.getItem('gazzolalab-tema'); } catch (e) { t = null; } }
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
})();
