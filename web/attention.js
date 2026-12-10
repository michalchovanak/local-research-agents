// Tells the person that the team asked them something, the way macOS apps do it: a short sound and, when the app is not
// in front, a notification, a Dock badge with the number of open questions and one Dock bounce. In the Mac app the
// shell does all of that (the system's own Notification settings then decide about banner and sound); in a plain
// browser tab there is a soft tone and the number in the tab title.

const shell = () => (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.woaAttention) || null;

let openCount = 0;
let baseTitle = '';
const seen = new Set();

/** Number of open questions of the running research (0 clears the badge). */
export function setOpenCount(n) {
  n = Math.max(0, n | 0);
  if (n === openCount) return;
  openCount = n;
  const s = shell();
  if (s) s.postMessage({ kind: 'count', count: n });
  else paintTitle();
}

/** A question just arrived (live, not replayed from the log). */
export function questionAsked(runId, id, who, question) {
  const key = runId + ':' + id;
  if (seen.has(key)) return;
  seen.add(key);
  const s = shell();
  if (s) s.postMessage({ kind: 'question', runId: String(runId), title: `${who || 'The team'} has a question for you`, body: String(question || '').slice(0, 240) });
  else tone();
}

// ---- browser fallback ----

function paintTitle() {
  const t = document.title.replace(/^\(\d+\) /, '');
  baseTitle = t;
  document.title = openCount ? `(${openCount}) ${t}` : t;
}
// the router sets the title on every navigation; put the number back
new MutationObserver(() => {
  if (shell() || !openCount || /^\(\d+\) /.test(document.title)) return;
  paintTitle();
}).observe(document.querySelector('title') || document.head, { childList: true, subtree: true, characterData: true });

let ac = null;
/** Two soft rising notes, about a third of a second. Silent when the browser has not allowed sound yet. */
function tone() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = ac || new AC();
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    const t0 = ac.currentTime + 0.02;
    [[660, 0], [880, 0.14]].forEach(([f, at]) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.12, t0 + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.22);
      o.connect(g).connect(ac.destination);
      o.start(t0 + at);
      o.stop(t0 + at + 0.25);
    });
  } catch { /* no sound is fine */ }
}
