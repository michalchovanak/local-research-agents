// Dev only: seed data for web/dev-fixture.js (finished runs, notes, a long report). Not used by the app.

export const NOTES = [
  { noteId: 'n001', title: 'How a ten-person studio runs research agents on one workstation', url: 'https://studio-notes.example.org/local-agents-workstation', by: 'scout-a', round: 1, lens: 'practice', sourceType: 'primary', published: '2026-02-11', verdict: 'keep', reason: 'Named practitioner, concrete setup, own numbers.', quote: 'We run one 35B model and let it work overnight; the morning review takes about forty minutes.', quoteVerified: true,
    body: 'A ten-person branding studio describes running a single 35B-parameter model on a workstation with 64 GB of memory. Agents search and read pages overnight; a person reviews the cited report the next morning.\n\n- Setup took two days\n- Review time: about forty minutes per report\n- The studio still checks every number against the source' },
  { noteId: 'n002', title: 'Survey of 412 design studios on AI tool adoption', url: 'https://survey.example.com/studios-2025', by: 'scout-b', round: 1, lens: 'research', sourceType: 'primary', published: '2025-11', verdict: 'keep', reason: 'Large sample, method published.', quote: '61% of studios use a hosted assistant weekly; 9% run any model locally.', quoteVerified: true,
    body: 'The survey covers 412 studios in 18 countries. 61% use a hosted assistant weekly, while 9% run a model locally. The main reasons given for staying hosted are setup effort and model quality.' },
  { noteId: 'n003', title: 'Local model release roundup, autumn 2026', url: 'https://models.example.net/roundup-autumn-2026', by: 'scout-a', round: 1, lens: 'technology', sourceType: 'publication', published: '2026-10-02', verdict: 'keep', reason: 'Independent tester, dated, links to weights.', quote: null, quoteVerified: null,
    body: 'Three open-weight models released this autumn run acceptably on a single workstation. The roundup tests tool calling and long-document reading and reports where each one fails.' },
  { noteId: 'n004', title: 'Analyst forecast: agents in creative work by 2028', url: 'https://analysts.example.com/forecast-agents-2028', by: 'scout-b', round: 2, lens: 'forecast', sourceType: 'publication', published: '2026-06-20', verdict: 'weak', reason: 'Forecast is thin.', weakReasons: ['The forecast rests on a single survey of software vendors', 'No method section'], quote: null, quoteVerified: null,
    body: 'The analyst expects most mid-size creative teams to use research agents by 2028. The report gives one chart and no description of how the figure was derived.' },
  { noteId: 'n005', title: 'Cost per research hour: local versus hosted models', url: 'https://costs.example.org/research-hour', by: 'scout-a', round: 2, lens: 'economics', sourceType: 'primary', published: '2026-08-14', verdict: 'keep', reason: 'Shows the calculation.', quote: 'At 40 research hours a month the workstation pays for itself in under seven months.', quoteVerified: true,
    body: 'The author compares electricity and hardware depreciation with hosted API fees for the same workload and publishes the spreadsheet. Break-even depends mostly on monthly volume.' },
  { noteId: 'n006', title: 'Copyright and training data: what agencies must disclose', url: 'https://law.example.eu/agency-disclosure', by: 'scout-b', round: 2, lens: 'risks', sourceType: 'publication', published: '2026-05-03', verdict: 'keep', reason: 'Law firm, cites the regulation.', quote: null, quoteVerified: null,
    body: 'Agencies delivering AI-assisted work to EU clients may need to say which parts were machine-generated. The note summarises the duty and what counts as sufficient disclosure.' },
  { noteId: 'n007', title: 'Vendor case study: agency doubles output with agents', url: 'https://vendor.example.com/case-studies/agency-doubles', by: 'scout-a', round: 2, lens: 'practice', sourceType: 'other', published: '2026-04-09', verdict: 'weak', vendorClaim: true, reason: 'Written by the vendor.', weakReasons: ['Written by the vendor that sells the product', 'Numbers were not independently checked'], quote: 'Output doubled within one quarter.', quoteVerified: false,
    body: 'The vendor reports that a customer agency doubled its output. No baseline or method is given.' },
  { noteId: 'n008', title: 'Press release: breakthrough local model', url: 'https://press.example.com/breakthrough', by: 'scout-b', round: 2, lens: 'technology', sourceType: 'other', published: null, verdict: 'reject', vendorClaim: true, reason: 'Marketing without evidence.', quote: null, quoteVerified: null,
    body: 'A press release with benchmark claims and no data.' },
  { noteId: 'n009', title: 'Context length and accuracy: a controlled study', url: 'https://labs.example.edu/context-study', by: 'scout-a', round: 3, lens: 'research', sourceType: 'primary', published: '2026-07', verdict: 'keep', reason: 'Controlled study with data.', quote: 'Accuracy fell by 12% once inputs passed 8,000 tokens.', quoteVerified: true,
    body: 'Researchers test five models on question answering over documents of growing length. Accuracy falls by 12% once inputs pass 8,000 tokens, with large differences between models.' },
  { noteId: 'n010', title: 'Blog post on hardware payback for small teams', url: 'https://blog.example.net/hardware-payback', by: 'scout-b', round: 3, lens: 'economics', sourceType: 'other', published: '2026-03', verdict: 'weak', reason: 'One author, no data.', weakReasons: ['Single anecdote, no data shared'], quote: null, quoteVerified: null,
    body: 'A freelancer describes buying a workstation and saving money. The post gives no figures.' },
  { noteId: 'n011', title: 'Prompt injection in browsing agents', url: 'https://security.example.org/prompt-injection-agents', by: 'scout-a', round: 3, lens: 'risks', sourceType: 'primary', published: '2026-09-18', verdict: 'keep', reason: 'Security team, reproducible.', quote: 'Every agent we tested followed at least one hidden instruction found on a web page.', quoteVerified: true,
    body: 'Security researchers hid instructions in web pages and measured how often agents followed them. All tested agents did at least once. Treating page text as data and limiting tools reduces the problem.' },
  { noteId: 'n012', title: 'Interview: head of design on 2027 plans', url: 'https://magazine.example.com/interview-head-of-design', by: 'scout-b', round: 3, lens: 'forecast', sourceType: 'publication', published: '2026-09-30', verdict: 'keep', reason: 'Named practitioner with a track record.', quote: null, quoteVerified: null,
    body: 'The head of design at a 60-person agency expects research agents to become a standard part of the pitch process in 2027, and expects juniors to be hired for judgement rather than tooling.' },
];

export const LONG_REPORT = `# Local LLM agents for small studios: what works in 2026

## Recommendation

1. Start with one overnight research task per week on a single workstation, and review the cited report the next morning [n001] [n005]. Keep the human review: studios that do this report about forty minutes of checking per report [n001].
2. Choose an open-weight model from the autumn 2026 releases that passed tool-calling tests, rather than the newest announcement [n003] [n008].
3. Keep inputs short. Accuracy fell by 12% once documents passed 8,000 tokens, so split long sources into parts [n009].
4. Treat anything a vendor wrote about its own product as a claim, not a finding [n007].

## What leaders are doing

A ten-person branding studio runs one 35B model on a workstation with 64 GB of memory and lets it work overnight [n001]. The setup took two days. The studio still checks every number against the source before it reaches a client [n001].

A head of design at a 60-person agency expects research agents to become a standard part of the pitch process in 2027, and expects to hire juniors for judgement rather than for tooling [n012].

Vendors report much larger gains. One case study claims output doubled within a quarter, but it was written by the vendor and gives no baseline [n007].

## What the research says

In a survey of 412 studios, 61% use a hosted assistant every week, while 9% run any model locally [n002]. The main reasons for staying hosted are setup effort and model quality [n002].

A controlled study of five models found that accuracy dropped by 12% once inputs passed 8,000 tokens, with large differences between models [n009]. This matters for research agents, which read long pages.

## What is new

Three open-weight models released in autumn 2026 run acceptably on one workstation. An independent roundup tested tool calling and long-document reading and published where each model fails [n003]. A press release claiming a breakthrough came with no data and was not used [n008].

## What is forecast

One analyst expects most mid-size creative teams to use research agents by 2028 [n004]. The figure rests on a single survey of software vendors and the report has no method section, so treat it as a guess. The agency interview points the same way but is a single view [n012].

## What it costs and returns

At 40 research hours a month, a workstation pays for itself in under seven months compared with hosted fees, according to the one source that shows its calculation [n005]. Break-even depends mostly on monthly volume. A freelancer reports savings but shares no figures [n010].

## What can go wrong

Agents that browse can be steered by text on a web page. Security researchers hid instructions in pages and every tested agent followed at least one [n011]. Treat page text as data and limit what tools the agent may call [n011].

Agencies delivering AI-assisted work to EU clients may have to say which parts were machine-generated [n006]. Check the duty before the first client delivery.

## What we could not find out

- How much review time falls after the first month of use. Only one studio describes its routine [n001].
- Whether local models match hosted ones on non-English sources. No source tested this.
- Long-run hardware failure rates for always-on workstations.

## Terms explained

Explanations are the model's own and are not sourced.

**Context length** — How much text a model can read at once. Longer is not always better: accuracy can fall as the input grows.

**Open-weight model** — A model whose trained parameters are published, so anyone can run it on their own computer.

**Prompt injection** — Hidden instructions inside content an AI reads, written to make it do something its owner did not ask for.

**Tool calling** — The ability of a model to ask for a search or a file read and use the answer in its next step.

## Sources

- [n001] How a ten-person studio runs research agents on one workstation: https://studio-notes.example.org/local-agents-workstation
- [n002] Survey of 412 design studios on AI tool adoption: https://survey.example.com/studios-2025
- [n003] Local model release roundup, autumn 2026: https://models.example.net/roundup-autumn-2026
- [n004] Analyst forecast: agents in creative work by 2028: https://analysts.example.com/forecast-agents-2028
- [n005] Cost per research hour: local versus hosted models: https://costs.example.org/research-hour
- [n006] Copyright and training data: what agencies must disclose: https://law.example.eu/agency-disclosure
- [n007] Vendor case study: agency doubles output with agents: https://vendor.example.com/case-studies/agency-doubles
- [n009] Context length and accuracy: a controlled study: https://labs.example.edu/context-study
- [n010] Blog post on hardware payback for small teams: https://blog.example.net/hardware-payback
- [n011] Prompt injection in browsing agents: https://security.example.org/prompt-injection-agents
- [n012] Interview: head of design on 2027 plans: https://magazine.example.com/interview-head-of-design
`;

export const SHORT_REPORT = `# Pricing models for AI-assisted design retainers

## Recommendation

Keep the retainer fee for the relationship and price research or production add-ons separately, so clients see what the machine work costs [n005].

## What the research says

Studios that moved to value-based billing still report the hardest conversation is the first one [n002].

## What we could not find out

- No source compares retainers with project fees after AI adoption.

## Terms explained

Explanations are the model's own and are not sourced.

**Retainer** — A fixed monthly fee that keeps a studio available to a client.
`;
