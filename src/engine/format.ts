// The shape of the result, chosen next to the task: a full report (the default), a one-page summary or a comparison table.
// The question and the wanted shape are two different things, so the shape is its own field and its own lines in the
// prompts; a run without a format prompts exactly as before.

export const FORMATS = ['report', 'summary', 'table'] as const;
export type ReportFormat = (typeof FORMATS)[number];
export const FORMAT_LABEL: Record<ReportFormat, string> = { report: 'Full report', summary: 'One-page summary', table: 'Comparison table' };

export const COMPARISON_HEADING = 'Comparison';
/** sections of a one-page summary, "What we could not find out" included */
export const SUMMARY_MAX_SECTIONS = 4;
/** notes the comparison table is written from */
export const TABLE_MAX_NOTES = 24;

export function parseFormat(v: unknown): { ok: true; format: ReportFormat } | { ok: false; error: string } {
  if (v === undefined || v === null || v === '') return { ok: true, format: 'report' };
  if (typeof v === 'string' && (FORMATS as readonly string[]).includes(v)) return { ok: true, format: v as ReportFormat };
  return { ok: false, error: `format must be one of: ${FORMATS.join(', ')}` };
}

/** Does the task itself ask for a table ("end with a comparison table", "compare them in a table")? */
export function taskAsksTable(task: string | null | undefined): boolean {
  return /\b(comparison|comparative|summary|side[- ]by[- ]side)\s+(table|matrix)\b|\b(in|as|with) a table\b|\btable (of|that|which|comparing|with)\b/i.test(String(task ?? ''));
}

/** A full report whose task asks for a table gets the engine's table section too; the rest of the report stays as it is. */
export function wantsTable(f: ReportFormat | null | undefined, task?: string | null): boolean {
  return f === 'table' || ((f ?? 'report') === 'report' && taskAsksTable(task));
}

const TABLE_IN_REPORT = `The task asks for a comparison table. The engine adds a section "${COMPARISON_HEADING}" with the table itself: do not plan a comparison or table section of your own, and do not put the word "table" in a heading.\n\n`;

/** Lines for the outline prompt (user message). Empty for a full report whose task asks for no table. */
export function formatOutlineBlock(f: ReportFormat | null | undefined, task?: string | null): string {
  if ((f ?? 'report') === 'report' && taskAsksTable(task)) return TABLE_IN_REPORT;
  if (f === 'summary') return `Result wanted by the requester: a ONE-PAGE SUMMARY. Plan at most ${SUMMARY_MAX_SECTIONS - 1} sections besides the last one, each around the notes that matter most for the task. This replaces "5 to 8 sections".\n\n`;
  if (f === 'table') return `Result wanted by the requester: a COMPARISON TABLE. The engine adds a section "${COMPARISON_HEADING}" with the table itself; plan the other sections as usual, but short, and do not plan a comparison section of your own.\n\n`;
  return '';
}

/** Lines for the prompt of one section. `table`: this is the section that holds the table. */
export function formatSectionBlock(f: ReportFormat | null | undefined, table = false): string {
  if (table) {
    return (
      `This section is the comparison table the requester asked for. Write ONE Markdown table and nothing else: no sentence before or after it.\n` +
      `- One row for each option the notes describe (a tool, product, vendor, approach). The first column names the option.\n` +
      `- 3 to 5 more columns for the criteria that matter most for the task (for example price, what it is best at, limits, who uses it).\n` +
      `- A cell is a few words or a number, never a full sentence, and every cell that states a fact ends with its note id, like [n003].\n` +
      `- Where the notes say nothing, write "not stated". Never invent a value and never fill a cell from general knowledge.\n` +
      `- Use the usual Markdown form: a header row, then a row of dashes (| --- | --- |), then the rows.\n` +
      `This replaces "1 to 3 short paragraphs".\n\n`
    );
  }
  if (f === 'summary') return `The requester asked for a one-page summary: write ONE short paragraph of at most 4 sentences, with only the facts that change what the requester should do. This replaces "1 to 3 short paragraphs".\n\n`;
  if (f === 'table') return `The requester asked for a comparison table, which is its own section: keep this section to one short paragraph that adds what a table cannot show.\n\n`;
  return '';
}

/** Lines for the recommendation prompt. */
export function formatRecommendBlock(f: ReportFormat | null | undefined): string {
  if (f === 'summary') return `The requester asked for a one-page summary: write at most 3 numbered steps, each at most 2 sentences. This replaces "4 to 6 numbered steps".\n\n`;
  if (f === 'table') return `The requester asked for a comparison table: write at most 3 numbered steps, the first naming the one option to choose and why. This replaces "4 to 6 numbered steps".\n\n`;
  return '';
}

/** Lines for the judge. */
export function formatJudgeBlock(f: ReportFormat | null | undefined, task?: string | null): string {
  if ((f ?? 'report') === 'report' && taskAsksTable(task)) return `The task asks for a comparison table. The report must contain one, with cited cells; lower the score when it is missing. Cells that say "not stated" are honest gaps, not errors.\n\n`;
  if (f === 'summary') return `The requester asked for a one-page summary. Judge it as one: never lower the score because the report is short or because a section is brief, and do not list "more detail" as missing. Lower it when it is longer than a page or padded.\n\n`;
  if (f === 'table') return `The requester asked for a comparison table. The report must contain a table that compares the options side by side, with cited cells; lower the score when it is missing, when cells have no citation, or when the options are only compared in prose. Cells that say "not stated" are honest gaps, not errors.\n\n`;
  return '';
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Does the text hold a Markdown table (a header row, a row of dashes and at least one more row)? */
export function hasTable(text: string): boolean {
  const lines = String(text).split('\n');
  return lines.some((l, i) => TABLE_ROW.test(l) && TABLE_SEP.test(lines[i + 1] ?? '') && lines[i + 1].includes('-') && TABLE_ROW.test(lines[i + 2] ?? ''));
}

/** Applies `fn` to the prose of a text and leaves the lines of a Markdown table exactly as they are. */
export function outsideTables(text: string, fn: (prose: string) => string): string {
  const lines = String(text).split('\n');
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (!prose.length) return;
    const joined = prose.join('\n');
    out.push(joined.trim() ? fn(joined) : joined);
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (TABLE_ROW.test(lines[i]) && TABLE_SEP.test(lines[i + 1] ?? '')) {
      flush();
      const block = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) block.push(lines[i++]);
      i--;
      out.push(block.join('\n'));
    } else prose.push(lines[i]);
  }
  flush();
  return out.join('\n');
}
