// Runs before the first paint so the page never flashes the wrong theme.
(function () {
  var choice = null;
  try { choice = localStorage.getItem('prc.theme'); } catch (e) { /* storage blocked */ }
  var dark = choice === 'dark' || (choice !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0e1514' : '#eef1f0');
})();
