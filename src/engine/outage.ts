// Detects that web search has stopped working during a round (the engines block or rate-limit the app), so the run can stop
// with a clear reason instead of using up its rounds and writing a report from almost nothing.

export const OUTAGE_MIN_SEARCHES = 8;
export const OUTAGE_EMPTY_SHARE = 0.85;
export const OUTAGE_MAX_NOTES = 2;

/**
 * The message to stop the run with, or null. A round counts as an outage when it ran at least OUTAGE_MIN_SEARCHES web searches,
 * at least OUTAGE_EMPTY_SHARE of them were blocked (the provider rate-limited the app or no engine behind SearXNG answered), and it saved at most OUTAGE_MAX_NOTES notes (the extra sources may
 * still have found a page or two).
 */
export function searchOutage(s: { total: number; blocked: number }, notesThisRound: number): string | null {
  if (s.total < OUTAGE_MIN_SEARCHES || notesThisRound > OUTAGE_MAX_NOTES) return null;
  if (s.blocked / s.total < OUTAGE_EMPTY_SHARE) return null;
  return (
    `Web search is not working: ${s.blocked} of ${s.total} searches in this round were blocked or timed out at the search engines. ` +
    `I stopped the research instead of writing a report from almost no sources. ` +
    `Check the search status in Settings, wait a while or switch the search engine, then start again.`
  );
}
