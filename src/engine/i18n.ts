// The language of a report. The model writes in the language of the task; the headings and sentences the engine itself
// puts into a report were English only, so a Slovak report had "Recommendation" and "Sources" in it. Inside the engine
// everything stays in its English form (sections.json, prompts, comparisons by heading). The words are translated when
// the report is written to report.md, and read back into the English form where the engine reads that file.
//
// Languages with a table here get translated reports; any other language keeps the English words.

export type Lang = 'en' | 'sk' | 'cs' | 'de';
export const LANGS: Lang[] = ['en', 'sk', 'cs', 'de'];

interface Words {
  recommendation: string;
  notFound: string;
  comparison: string;
  sources: string;
  fromYou: string;
  assumptions: string;
  terms: string;
  otherFindings: string;
  furtherFindings: string;
  lens: Record<string, string>;
  /** whole sentences the engine writes without the model */
  emptySection: string;
  placeholder: string;
  noRecommendation: string;
  noRecommendationYet: string;
  gaveUp: string;
  noSourceFor: string;
  notAnswered: string;
  assumed: string;
  noGaps: string;
  /** words inside the Sources list */
  undated: string;
  yourDocument: string;
  part: string;
  asked: string;
  unanswered: string;
  topic: string;
  differentSource: string;
  /** the lens questions the engine adds when the editor left a lens out: [template, alternative] without "Topic: ..." */
  questions: Record<string, [string, string]>;
  /** the two wordings of the "newest developments" question; {angle} is the plain name of the lens */
  fresh: [string, string];
  lensPlain: Record<string, string>;
}

const EN: Words = {
  recommendation: 'Recommendation',
  notFound: 'What we could not find out',
  comparison: 'Comparison',
  sources: 'Sources',
  fromYou: 'From you',
  assumptions: 'Assumptions',
  terms: 'Terms explained',
  otherFindings: 'Other findings',
  furtherFindings: 'Further findings',
  lens: {
    practice: 'What leaders are doing',
    research: 'What the research says',
    technology: 'What is new',
    forecast: 'What is forecast',
    economics: 'What it costs and returns',
    risks: 'What can go wrong',
  },
  emptySection: 'No usable note covers this topic yet; it is not known from the sources.',
  placeholder: 'This section could not be written in this round.',
  noRecommendation: 'No recommendation could be written in this round; the sections below hold the findings.',
  noRecommendationYet: 'No usable notes have been collected yet, so there is no recommendation.',
  gaveUp: 'The team searched for these in two rounds and found no usable source, so it stopped asking:',
  noSourceFor: 'No usable source has been found yet for:',
  notAnswered: 'The research has not answered these questions yet:',
  assumed: 'We worked with these assumptions because you have not answered the questions yet:',
  noGaps: 'The research reported no open gaps this round. Facts that no public source states, such as prices that are not yet announced, stay unknown.',
  undated: 'undated',
  yourDocument: 'your document',
  part: 'part',
  asked: 'asked',
  unanswered: 'not answered',
  topic: 'Topic',
  differentSource: 'Use a different kind of source than before.',
  questions: {
    practice: [
      'Which leading organisations and named practitioners are already doing this, and what do their own case studies, essays, talks or interviews say?',
      'Which named reports, conference talks or interviews describe how specific companies or named experts handle this in practice?',
    ],
    research: [
      'Which studies, surveys or industry and analyst reports with numbers exist on this, and what do they find?',
      'Which named analyst firms, universities or professional bodies published survey results or benchmarks on this, and what numbers do they give?',
    ],
    technology: [
      'Which tools or capabilities were released recently, and what do their own documentation or release notes say they do?',
      'Which products or features were announced in the last 12 months according to independent reviews or release notes, and what do they do?',
    ],
    forecast: [
      'What do named analysts or leaders predict for the next one to three years, and on what evidence?',
      'Which named analyst firms (for example Gartner, Forrester, McKinsey, IDC) or named executives published a forecast or outlook for this, and what does it say?',
    ],
    economics: [
      'What do current published prices, measured time savings, or revenue and margin figures show?',
      'Which published price lists, case-study figures or named surveys give costs, hours saved or revenue effects for this?',
    ],
    risks: [
      'What failures, limits, legal or quality problems and counter-arguments are documented?',
      'Which court cases, regulator statements, audits or named critics describe problems or limits of this?',
    ],
  },  fresh: [
    'What are the newest developments in the last 12 months (new releases, launches, what changed) for this angle: {angle}? Name the products and people.',
    'Which named products, projects or people made news on this in the last 12 months, and what exactly did they announce or publish? Angle: {angle}.',
  ],
  lensPlain: { practice: 'what others do', research: 'studies and reports', technology: 'new tools and technology', forecast: 'where it is heading', economics: 'costs and prices', risks: 'legal and risks' },
};

const SK: Words = {
  recommendation: 'Odporúčanie',
  notFound: 'Čo sa nepodarilo zistiť',
  comparison: 'Porovnanie',
  sources: 'Zdroje',
  fromYou: 'Od vás',
  assumptions: 'Predpoklady',
  terms: 'Vysvetlenie pojmov',
  otherFindings: 'Ďalšie zistenia',
  furtherFindings: 'Ďalšie zistenia',
  lens: {
    practice: 'Čo robia lídri',
    research: 'Čo hovorí výskum',
    technology: 'Čo je nové',
    forecast: 'Čo sa predpovedá',
    economics: 'Koľko to stojí a čo prináša',
    risks: 'Čo sa môže pokaziť',
  },
  emptySection: 'Túto tému zatiaľ nepokrýva žiadna použiteľná poznámka; zo zdrojov to nie je známe.',
  placeholder: 'Túto sekciu sa v tomto kole nepodarilo napísať.',
  noRecommendation: 'V tomto kole sa nepodarilo napísať odporúčanie; zistenia sú v sekciách nižšie.',
  noRecommendationYet: 'Zatiaľ nie sú žiadne použiteľné poznámky, preto tu nie je odporúčanie.',
  gaveUp: 'Tím toto hľadal v dvoch kolách, nenašiel použiteľný zdroj a prestal sa na to pýtať:',
  noSourceFor: 'Zatiaľ sa nenašiel použiteľný zdroj pre:',
  notAnswered: 'Na tieto otázky výskum zatiaľ neodpovedal:',
  assumed: 'Pracovali sme s týmito predpokladmi, lebo ste na otázky zatiaľ neodpovedali:',
  noGaps: 'Výskum v tomto kole nehlásil žiadne otvorené medzery. Fakty, ktoré neuvádza žiadny verejný zdroj, napríklad ešte neoznámené ceny, ostávajú neznáme.',
  undated: 'bez dátumu',
  yourDocument: 'váš dokument',
  part: 'časť',
  asked: 'otázka',
  unanswered: 'bez odpovede',
  topic: 'Téma',
  differentSource: 'Použite iný druh zdroja než predtým.',
  questions: {
    practice: [
      'Ktoré popredné organizácie a menovaní odborníci to už robia a čo hovoria ich vlastné prípadové štúdie, eseje, prednášky alebo rozhovory?',
      'Ktoré menované správy, konferenčné prednášky alebo rozhovory opisujú, ako to konkrétne firmy alebo menovaní odborníci riešia v praxi?',
    ],
    research: [
      'Aké štúdie, prieskumy alebo odvetvové a analytické správy s číslami o tom existujú a čo zistili?',
      'Ktoré menované analytické firmy, univerzity alebo profesijné združenia o tom zverejnili výsledky prieskumov alebo porovnaní a aké čísla uvádzajú?',
    ],
    technology: [
      'Aké nástroje alebo možnosti vyšli nedávno a čo o nich hovorí ich vlastná dokumentácia alebo poznámky k vydaniu?',
      'Ktoré produkty alebo funkcie boli oznámené za posledných 12 mesiacov podľa nezávislých recenzií alebo poznámok k vydaniu a čo robia?',
    ],
    forecast: [
      'Čo predpovedajú menovaní analytici alebo lídri na najbližší jeden až tri roky a o aké dôkazy sa opierajú?',
      'Ktoré menované analytické firmy (napríklad Gartner, Forrester, McKinsey, IDC) alebo menovaní manažéri k tomu zverejnili prognózu alebo výhľad a čo hovorí?',
    ],
    economics: [
      'Čo ukazujú aktuálne zverejnené ceny, namerané úspory času alebo údaje o tržbách a marži?',
      'Ktoré zverejnené cenníky, čísla z prípadových štúdií alebo menované prieskumy uvádzajú náklady, ušetrené hodiny alebo vplyv na tržby?',
    ],
    risks: [
      'Aké zlyhania, limity, právne alebo kvalitatívne problémy a protiargumenty sú zdokumentované?',
      'Ktoré súdne prípady, vyjadrenia regulátorov, audity alebo menovaní kritici opisujú problémy alebo limity tejto veci?',
    ],
  },  fresh: [
    'Čo je najnovšie za posledných 12 mesiacov (nové vydania, uvedenia, čo sa zmenilo) z tohto uhla: {angle}? Uveďte produkty a ľudí menom.',
    'Ktoré menované produkty, projekty alebo ľudia boli za posledných 12 mesiacov v správach k tejto téme a čo presne oznámili alebo zverejnili? Uhol: {angle}.',
  ],
  lensPlain: { practice: 'čo robia iní', research: 'štúdie a správy', technology: 'nové nástroje a technológie', forecast: 'kam to smeruje', economics: 'náklady a ceny', risks: 'právo a riziká' },
};

const CS: Words = {
  recommendation: 'Doporučení',
  notFound: 'Co se nepodařilo zjistit',
  comparison: 'Srovnání',
  sources: 'Zdroje',
  fromYou: 'Od vás',
  assumptions: 'Předpoklady',
  terms: 'Vysvětlení pojmů',
  otherFindings: 'Další zjištění',
  furtherFindings: 'Další zjištění',
  lens: {
    practice: 'Co dělají lídři',
    research: 'Co říká výzkum',
    technology: 'Co je nového',
    forecast: 'Co se předpovídá',
    economics: 'Kolik to stojí a co přináší',
    risks: 'Co se může pokazit',
  },
  emptySection: 'Toto téma zatím nepokrývá žádná použitelná poznámka; ze zdrojů to není známo.',
  placeholder: 'Tuto sekci se v tomto kole nepodařilo napsat.',
  noRecommendation: 'V tomto kole se nepodařilo napsat doporučení; zjištění jsou v sekcích níže.',
  noRecommendationYet: 'Zatím nejsou žádné použitelné poznámky, proto tu není doporučení.',
  gaveUp: 'Tým toto hledal ve dvou kolech, nenašel použitelný zdroj a přestal se na to ptát:',
  noSourceFor: 'Zatím se nenašel použitelný zdroj pro:',
  notAnswered: 'Na tyto otázky výzkum zatím neodpověděl:',
  assumed: 'Pracovali jsme s těmito předpoklady, protože jste na otázky zatím neodpověděli:',
  noGaps: 'Výzkum v tomto kole nehlásil žádné otevřené mezery. Fakta, která neuvádí žádný veřejný zdroj, například dosud neoznámené ceny, zůstávají neznámá.',
  undated: 'bez data',
  yourDocument: 'váš dokument',
  part: 'část',
  asked: 'otázka',
  unanswered: 'bez odpovědi',
  topic: 'Téma',
  differentSource: 'Použijte jiný druh zdroje než předtím.',
  questions: {
    practice: [
      'Které přední organizace a jmenovaní odborníci to už dělají a co říkají jejich vlastní případové studie, eseje, přednášky nebo rozhovory?',
      'Které jmenované zprávy, konferenční přednášky nebo rozhovory popisují, jak to konkrétní firmy nebo jmenovaní odborníci řeší v praxi?',
    ],
    research: [
      'Jaké studie, průzkumy nebo oborové a analytické zprávy s čísly o tom existují a co zjistily?',
      'Které jmenované analytické firmy, univerzity nebo profesní sdružení o tom zveřejnily výsledky průzkumů nebo srovnání a jaká čísla uvádějí?',
    ],
    technology: [
      'Jaké nástroje nebo možnosti vyšly nedávno a co o nich říká jejich vlastní dokumentace nebo poznámky k vydání?',
      'Které produkty nebo funkce byly oznámeny za posledních 12 měsíců podle nezávislých recenzí nebo poznámek k vydání a co dělají?',
    ],
    forecast: [
      'Co předpovídají jmenovaní analytici nebo lídři na příští jeden až tři roky a o jaké důkazy se opírají?',
      'Které jmenované analytické firmy (například Gartner, Forrester, McKinsey, IDC) nebo jmenovaní manažeři k tomu zveřejnili prognózu nebo výhled a co říká?',
    ],
    economics: [
      'Co ukazují aktuální zveřejněné ceny, naměřené úspory času nebo údaje o tržbách a marži?',
      'Které zveřejněné ceníky, čísla z případových studií nebo jmenované průzkumy uvádějí náklady, ušetřené hodiny nebo vliv na tržby?',
    ],
    risks: [
      'Jaká selhání, limity, právní nebo kvalitativní problémy a protiargumenty jsou zdokumentovány?',
      'Které soudní případy, vyjádření regulátorů, audity nebo jmenovaní kritici popisují problémy nebo limity této věci?',
    ],
  },  fresh: [
    'Co je nejnovějšího za posledních 12 měsíců (nová vydání, uvedení, co se změnilo) z tohoto úhlu: {angle}? Uveďte produkty a lidi jménem.',
    'Které jmenované produkty, projekty nebo lidé byli za posledních 12 měsíců ve zprávách k tomuto tématu a co přesně oznámili nebo zveřejnili? Úhel: {angle}.',
  ],
  lensPlain: { practice: 'co dělají ostatní', research: 'studie a zprávy', technology: 'nové nástroje a technologie', forecast: 'kam to směřuje', economics: 'náklady a ceny', risks: 'právo a rizika' },
};

const DE: Words = {
  recommendation: 'Empfehlung',
  notFound: 'Was wir nicht herausfinden konnten',
  comparison: 'Vergleich',
  sources: 'Quellen',
  fromYou: 'Von Ihnen',
  assumptions: 'Annahmen',
  terms: 'Begriffe erklärt',
  otherFindings: 'Weitere Ergebnisse',
  furtherFindings: 'Weitere Ergebnisse',
  lens: {
    practice: 'Was führende Organisationen tun',
    research: 'Was die Forschung sagt',
    technology: 'Was neu ist',
    forecast: 'Was vorhergesagt wird',
    economics: 'Was es kostet und bringt',
    risks: 'Was schiefgehen kann',
  },
  emptySection: 'Zu diesem Thema gibt es noch keine brauchbare Notiz; aus den Quellen ist es nicht bekannt.',
  placeholder: 'Dieser Abschnitt konnte in dieser Runde nicht geschrieben werden.',
  noRecommendation: 'In dieser Runde konnte keine Empfehlung geschrieben werden; die Ergebnisse stehen in den Abschnitten unten.',
  noRecommendationYet: 'Es gibt noch keine brauchbaren Notizen, daher gibt es keine Empfehlung.',
  gaveUp: 'Das Team hat danach in zwei Runden gesucht, keine brauchbare Quelle gefunden und fragt nicht weiter:',
  noSourceFor: 'Noch keine brauchbare Quelle gefunden für:',
  notAnswered: 'Diese Fragen hat die Recherche noch nicht beantwortet:',
  assumed: 'Wir haben mit diesen Annahmen gearbeitet, weil Sie die Fragen noch nicht beantwortet haben:',
  noGaps: 'Die Recherche hat in dieser Runde keine offenen Lücken gemeldet. Fakten, die keine öffentliche Quelle nennt, etwa noch nicht angekündigte Preise, bleiben unbekannt.',
  undated: 'ohne Datum',
  yourDocument: 'Ihr Dokument',
  part: 'Teil',
  asked: 'Frage',
  unanswered: 'nicht beantwortet',
  topic: 'Thema',
  differentSource: 'Nutzen Sie eine andere Art von Quelle als zuvor.',
  questions: {
    practice: [
      'Welche führenden Organisationen und namentlich bekannten Fachleute tun das bereits, und was sagen ihre eigenen Fallstudien, Essays, Vorträge oder Interviews?',
      'Welche namentlich genannten Berichte, Konferenzvorträge oder Interviews beschreiben, wie bestimmte Unternehmen oder Fachleute das in der Praxis handhaben?',
    ],
    research: [
      'Welche Studien, Umfragen oder Branchen- und Analystenberichte mit Zahlen gibt es dazu, und was ergeben sie?',
      'Welche namentlich genannten Analystenhäuser, Universitäten oder Berufsverbände haben dazu Umfrageergebnisse oder Vergleichswerte veröffentlicht, und welche Zahlen nennen sie?',
    ],
    technology: [
      'Welche Werkzeuge oder Funktionen sind kürzlich erschienen, und was sagen ihre eigene Dokumentation oder ihre Versionshinweise dazu?',
      'Welche Produkte oder Funktionen wurden laut unabhängigen Tests oder Versionshinweisen in den letzten 12 Monaten angekündigt, und was leisten sie?',
    ],
    forecast: [
      'Was sagen namentlich genannte Analysten oder Führungskräfte für die nächsten ein bis drei Jahre voraus, und worauf stützen sie sich?',
      'Welche namentlich genannten Analystenhäuser (zum Beispiel Gartner, Forrester, McKinsey, IDC) oder Führungskräfte haben dazu eine Prognose oder einen Ausblick veröffentlicht, und was steht darin?',
    ],
    economics: [
      'Was zeigen aktuell veröffentlichte Preise, gemessene Zeitersparnisse oder Umsatz- und Margenzahlen?',
      'Welche veröffentlichten Preislisten, Zahlen aus Fallstudien oder namentlich genannten Umfragen nennen Kosten, gesparte Stunden oder Umsatzeffekte dazu?',
    ],
    risks: [
      'Welche Fehlschläge, Grenzen, rechtlichen oder qualitativen Probleme und Gegenargumente sind dokumentiert?',
      'Welche Gerichtsverfahren, Äußerungen von Aufsichtsbehörden, Prüfungen oder namentlich genannten Kritiker beschreiben Probleme oder Grenzen davon?',
    ],
  },  fresh: [
    'Was sind die neuesten Entwicklungen der letzten 12 Monate (neue Versionen, Markteinführungen, was sich geändert hat) aus diesem Blickwinkel: {angle}? Nennen Sie Produkte und Personen beim Namen.',
    'Welche namentlich genannten Produkte, Projekte oder Personen haben dazu in den letzten 12 Monaten Schlagzeilen gemacht, und was genau haben sie angekündigt oder veröffentlicht? Blickwinkel: {angle}.',
  ],
  lensPlain: { practice: 'was andere tun', research: 'Studien und Berichte', technology: 'neue Werkzeuge und Technik', forecast: 'wohin es geht', economics: 'Kosten und Preise', risks: 'Recht und Risiken' },
};

const TABLE: Record<Lang, Words> = { en: EN, sk: SK, cs: CS, de: DE };

export function wordsOf(lang: Lang | null | undefined): Words {
  return TABLE[lang ?? 'en'] ?? EN;
}

/** "sk", "sk-SK", "Slovak", "slovenčina" -> 'sk'. Null for a language without a table. */
export function normLang(v: unknown): Lang | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^(en\b|eng|english)/.test(s)) return 'en';
  if (/^(sk\b|slk|slo|slovak|sloven[cč]ina|slovensk)/.test(s)) return 'sk';
  if (/^(cs\b|cz\b|ces|cze|czech|[cč]e[sš]tina|[cč]esk)/.test(s)) return 'cs';
  if (/^(de\b|deu|ger|german|deutsch)/.test(s)) return 'de';
  return null;
}

const HINTS: Record<Exclude<Lang, 'en'>, RegExp> = {
  sk: /[ľĺŕôä]|(?<!\p{L})(kto|čo|ktor[ýáé]|ako|prečo|sú|alebo|pre|koľko|máme|náš|našu|chcem|potrebujeme|porovnaj|nájdi|zisti)(?!\p{L})/giu,
  cs: /[ěřů]|(?<!\p{L})(kdo|co|kter[ýáé]|jak|proč|jsou|nebo|kolik|máme|náš|naši|chci|potřebujeme|porovnej|najdi|zjisti)(?!\p{L})/giu,
  de: /[ßäöü]|(?<!\p{L})(wer|was|welche[rs]?|wie|warum|und|oder|der|die|das|ist|sind|für|unser[e]?|vergleiche|finde)(?!\p{L})/giu,
};
const EN_HINT = /\b(who|what|which|how|why|the|and|or|is|are|for|our|should|compare|find|with)\b/gi;

/** The language of a text by its letters and small words; English when nothing else is clearly ahead. */
export function guessLang(text: string): Lang {
  const t = String(text ?? '');
  const score = (re: RegExp) => (t.match(re) ?? []).length;
  let best: Lang = 'en';
  let top = score(EN_HINT);
  for (const [lang, re] of Object.entries(HINTS) as [Exclude<Lang, 'en'>, RegExp][]) {
    const n = score(re);
    if (n > top) {
      best = lang;
      top = n;
    }
  }
  return best;
}

/** The language of a run: what the editor reported when it has a table, else the guess from the task. */
export function settleLang(reported: unknown, task: string): Lang {
  return normLang(reported) ?? guessLang(task);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

type HeadingKey = 'recommendation' | 'notFound' | 'comparison' | 'sources' | 'fromYou' | 'assumptions' | 'terms' | 'otherFindings' | 'furtherFindings';
const HEADING_KEYS: HeadingKey[] = ['recommendation', 'notFound', 'comparison', 'sources', 'fromYou', 'assumptions', 'terms', 'otherFindings', 'furtherFindings'];

/** The heading in the English form the engine works with: a translated fixed heading is turned back, anything else is returned as it is. */
export function canonicalHeading(heading: string): string {
  const h = norm(heading);
  for (const lang of LANGS) {
    if (lang === 'en') continue;
    const w = TABLE[lang];
    for (const k of HEADING_KEYS) if (norm(w[k]) === h) return EN[k];
    for (const [lens, text] of Object.entries(w.lens)) if (norm(text) === h) return EN.lens[lens];
  }
  return heading;
}

// what an editor writes when it translates the closing section by itself
const NOT_FOUND_LIKE = /(could not|couldn't|did not|didn't) (find|be found)|not find out|open questions|nezistil|nepodarilo zisti|nevieme|nepodařilo zjisti|nezjistil|nevíme|nicht herausfinden|nicht (ge)?finden|offene fragen/i;

/** Is this the closing section ("What we could not find out") in any wording? */
export function looksNotFound(heading: string): boolean {
  const c = canonicalHeading(heading);
  return norm(c) === norm(EN.notFound) || NOT_FOUND_LIKE.test(heading);
}

const headingLine = /^(#{2,3})\s+(.+?)\s*$/;

/**
 * The report as it is written to report.md: the engine's own headings, sentences and Sources words in the language of
 * the run. Text the model wrote is not touched. English (or a language without a table) returns the text unchanged.
 */
export function localizeReport(text: string, lang: Lang | null | undefined): string {
  const w = wordsOf(lang);
  if (w === EN) return text;
  const headings = new Map<string, string>();
  for (const k of HEADING_KEYS) headings.set(norm(EN[k]), w[k]);
  for (const [lens, t] of Object.entries(EN.lens)) headings.set(norm(t), w.lens[lens]);
  const whole = new Map<string, string>([
    [EN.emptySection, w.emptySection],
    [EN.placeholder, w.placeholder],
    [EN.noRecommendation, w.noRecommendation],
    [EN.noRecommendationYet, w.noRecommendationYet],
    [EN.noGaps, w.noGaps],
    [EN.gaveUp, w.gaveUp],
    [EN.notAnswered, w.notAnswered],
    [EN.assumed, w.assumed],
  ]);
  const lensList = new RegExp(`^${esc(EN.noSourceFor)} (.+)\\.$`);
  let inSources = false;
  return text
    .split('\n')
    .map((line) => {
      const m = headingLine.exec(line);
      if (m) {
        if (m[1] === '##') inSources = norm(m[2]) === norm(EN.sources);
        const to = headings.get(norm(m[2]));
        return to ? `${m[1]} ${to}` : line;
      }
      const t = line.trim();
      const fixed = whole.get(t);
      if (fixed) return fixed;
      const lm = lensList.exec(t);
      if (lm) return `${w.noSourceFor} ${lm[1].split('; ').map((x) => headings.get(norm(x)) ?? x).join('; ')}.`;
      if (inSources && line.startsWith('- ')) {
        return line
          .replace(/( — (?:[^—]*, )?)undated( — )/, (_x, a: string, b: string) => `${a}${w.undated}${b}`)
          .replace(/ — your document, /, ` — ${w.yourDocument}, `)
          .replace(/, part (\d+)( \(|$)/, (_x, n: string, end: string) => `, ${w.part} ${n}${end}`)
          .replace(/ \(asked: (.*); not answered\)$/, (_x, q: string) => ` (${w.asked}: ${q}; ${w.unanswered})`);
      }
      return line;
    })
    .join('\n');
}

/** report.md read back into the form the engine works with: the fixed headings in English (the rest is left alone). */
export function canonicalReport(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const m = headingLine.exec(line);
      if (!m) return line;
      const c = canonicalHeading(m[2]);
      return c === m[2] ? line : `${m[1]} ${c}`;
    })
    .join('\n');
}

const freshParts = (t: string): [string, string] => t.split('{angle}') as [string, string];

function swapQuestion(text: string, from: Words, to: Words): string {
  const tail = (rest: string) => rest.replace(` ${from.topic}: `, ` ${to.topic}: `).replace(from.differentSource, to.differentSource);
  for (const [lens, pair] of Object.entries(from.questions)) {
    for (let i = 0; i < 2; i++) if (text.startsWith(pair[i])) return to.questions[lens][i] + tail(text.slice(pair[i].length));
  }
  for (let i = 0; i < 2; i++) {
    const [head, end] = freshParts(from.fresh[i]);
    if (!text.startsWith(head)) continue;
    for (const [lens, plain] of Object.entries(from.lensPlain)) {
      const whole = head + plain + end;
      if (text.startsWith(whole)) return to.fresh[i].replace('{angle}', to.lensPlain[lens]) + tail(text.slice(whole.length));
    }
  }
  return text;
}

/** A lens question the engine added in English, in the language of the run. Any other question is returned as it is. */
export function localizeQuestion(text: string, lang: Lang | null | undefined): string {
  const w = wordsOf(lang);
  return w === EN ? text : swapQuestion(text, EN, w);
}

/** The English form of a lens question the engine translated (so a repeated question is still recognised). */
export function canonicalQuestion(text: string): string {
  for (const lang of LANGS) {
    if (lang === 'en') continue;
    const back = swapQuestion(text, TABLE[lang], EN);
    if (back !== text) return back;
  }
  return text;
}
