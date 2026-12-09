// Runs before first paint (classic script, no module): applies the saved reading face so the reader does not flash.
(function () {
  var face = 'serif';
  try { if (localStorage.getItem('woa.readFace') === 'sans') face = 'sans'; } catch (e) { /* storage unavailable */ }
  document.documentElement.dataset.read = face;
})();
