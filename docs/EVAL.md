# Evaluating report quality from outside the run

The judge role inside a run is part of the run: it reads the report the same team wrote, with the same model, and its score
decides when the run stops. It is not an independent measure. The evaluation harness (`scripts/eval.ts`, code in
`src/eval/`) scores a finished run from its files only, with numbers the run never saw. Use it to compare runs before and
after a change to the pipeline.

The idea is borrowed from the evaluation of STORM-style report writers (citation precision and recall, coverage). The code is
written for this project's run folders and does not reuse theirs.

## Commands

```
npm run eval -- score <runId> [<runId> ...]   score finished runs (table; --json for JSON; --out <file> writes the JSON)
npm run eval -- score <runId> --judge         add the model-based citation precision check
npm run eval -- tasks                         list the fixed task set (eval/tasks.json)
npm run eval -- run [--task id] [--rounds N] [--minutes N]   run the task set through the engine and score every run
npm run eval -- --help                        options and one-line metric definitions
```

`score` only reads. It never writes into `runs/` (`--out` writes where you say). It needs no model unless `--judge` is given.
`--report-file report.recomposed.md` scores the output of `scripts/recompose.ts` instead of `report.md`, which is the cheap
way to compare two versions of the report writer on the same notes. `--runs-dir <dir>` reads runs from another folder.

## What is read

`run.json`, `events.jsonl`, `drawer/<noteId>.md` (title, url, lens, sourceType, verdict, quote, body) and `report.md`. The
final report is the only version stored, so earlier versions are not scored. The fetched page text is not stored in the run
folder, so the judge sees the note (title, verified quote, body), not the page.

What counts as the report body: everything except headings, the `## Sources` section (with its "From you" and "Assumptions"
lists), the `## Terms explained` glossary, and the `## What we could not find out` section. A sentence is a claim sentence when
it has at least 3 words and is not a not-found sentence ("... is not known from the sources"). Sentence splitting and the
not-found phrases come from the engine's `report.ts`, so a bug there also moves these numbers.

## Metrics

| id | what it is |
|---|---|
| `citation-coverage` | Share of claim sentences that carry at least one `[n###]` or `[c###]` citation. Reported for all sentences and for sentences that contain a digit (numbers are where an unsourced claim does most harm). |
| `note-usage` | Usable notes (verdict keep or weak) cited anywhere in the body, divided by all usable notes. The uncited ids are listed. This is the number a step that rescues unused notes should raise. |
| `dangling` | Citation marks that point at a note id that was never saved, a fact id the requester never gave, or a rejected note; as a count and as a share of all marks. Should be 0. |
| `source-diversity` | Distinct hosts among the cited notes (`www.` removed), the share of citation marks that go to the most cited host, and the distinct cited notes by `sourceType` (primary, publication, aggregator, other, unknown). |
| `lens-coverage` | Lenses with at least one cited note whose verdict is keep, divided by the lenses the run asked about (the union of the lenses on its `round.started` events; the six standard lenses when the log has none), without the lenses the requester kept brief when the run has a `focus` (the score output then adds a "research focus" line). |
| `repetition` | Share of body sentences that repeat an earlier sentence. Two sentences repeat when the Dice overlap of their content words is at least 0.7; sentences with fewer than 5 content words are never compared. The detector is written inside `src/eval/` and shares no code with the engine. |
| `size-cost` | Report characters (whole file and body), sections (level 2 headings of the body), rounds, notes saved / kept / weak / rejected, wall time, tokens, and the in-run judge score. |
| `citation-precision` | Model-based, off by default. See below. |

### The repetition threshold

0.7 was chosen by reading real reports. Copies and light rewrites (a word swapped, a clause added, a citation moved) score 0.8
to 1.0. A recommendation that restates a section in other words scores about 0.4 to 0.7, and two different sentences that only
share the topic words score 0.4 or less. At 0.7 the metric counts repeated text, not repeated topics. The tests check one pair
on each side of the line. If you move the threshold, compare only runs scored with the same value (`REPEAT_THRESHOLD` in
`src/eval/text.ts`).

### Citation precision (`--judge`)

For a sample of cited sentences (default 30, `--sample N`), chosen with a seeded generator (`--seed N`, default 1, so the same
run gives the same sample), a model is shown the sentence and the notes it cites (up to 4) and answers `supported`, `partly`
or `not_supported`, with a one-line reason. The text of the notes and the sentence are wrapped as untrusted content the way
the engine wraps web text (`wrapUntrusted` in `roles.ts`). A sentence with several citations is judged against all of them
together: it passes when the notes together support it. The result is the three shares of the answered sentences, the count of
unreadable answers and failed calls, and the list of not-supported sentences with their note ids.

The judge uses the project's own model client. `--judge-model <id>` and `--judge-provider <id>` choose it; without them the
provider is the one chosen in the app and the model is `LRA_MODEL`. The first line of the output names the model that judges.
When it is the same model (and provider) that produced the run, a warning is printed: a model grades its own mistakes
leniently, so read the shares as an upper bound. For a fair check use a different, preferably stronger model. A cloud provider
receives the report sentences and note texts; choosing one is your decision, and the harness never picks one for you.
Citations to requester facts (`[c###]`) are not judged.

## What the numbers cannot tell you

- Citation coverage says a sentence has a citation, not that the citation is right. Pair it with precision.
- Note usage is a share of notes, not of information. A report can cite every note and still skip the important finding, and
  citing a weak note once counts the same as building a section on a strong one. It also rewards padding: more cited notes is
  not always a better report.
- Source diversity counts hosts. Ten posts on one site are one host; two hosts that syndicate each other count as two.
- Lens coverage uses the lenses the run itself chose to ask. A run that asked fewer lenses scores better. The in-run judge
  counts lenses in a different way (any non-rejected note), so the two numbers differ.
- Repetition finds near-copies. It does not find a paraphrase of an earlier point, and it does not judge whether repeating the
  recommendation in a summary is wanted.
- Nothing here measures whether the report is correct, complete for the task, well written or useful. Only a person reading it,
  or a comparison against a reference answer, does that. The harness covers what can be counted.
- Precision is a sample (30 sentences by default), judged by a model that can be wrong. With 30 sentences a difference of a
  few points is noise; look at the not-supported list, not only at the share.
- Wall time includes any time the run waited for the requester. Mock runs (`mock: true`) measure the mock provider only and are
  marked with a warning.

## Comparing two runs

1. Compare runs of the same task. The table prints a note when the tasks differ, because then the difference mixes the change
   in the pipeline with the change in topic. Even for one task, one run per version is a single draw from a noisy process (web
   results change daily, a local model is not deterministic); repeat it, or use the task set below, before believing a small
   difference.
2. Score them together: `npm run eval -- score <before> <after>`. The first run is the baseline: every other column shows the
   difference against it, in percentage points for shares and as a signed number otherwise, with "better" or "worse" where a
   direction exists. Size and cost rows have no direction (a longer report is not better or worse by itself).
3. Add `--out before-after.json` to keep the numbers; `--json` prints the same object, including a `comparison` list.
4. To test a change to the report writer alone, run `scripts/recompose.ts <runId>` on the same notes and score both files:
   `npm run eval -- score <runId> --report-file report.recomposed.md`, then compare with the original. This holds the research
   fixed.
5. Read the lists, not only the numbers: uncited usable notes, dangling ids, repeated pairs and not-supported sentences are
   in the table output and in the JSON.

## The fixed task set

`eval/tasks.json` holds 6 generic tasks of different kinds: a comparison of tools, an adoption plan, a market/number question,
a technical question, a recent-events question and a question with little public evidence. `npm run eval -- run` starts them
one after another through the engine (never two at once, the model is shared), waits for each to finish, scores it and writes
`eval/results/<timestamp>.json` after every task (the folder is git-ignored). The file holds the options, one entry per task
with the run id, the finish reason and the full score, and the mean of each metric over the tasks. Options: `--task <id>` for
one task, `--rounds N` (default 4), `--minutes N` (default 150, the limits of the app's "standard" depth), `--judge` to add
precision, `--mock` to use the mock provider (a dry run of the plumbing, no model). Ctrl+C stops the active run and ends the
evaluation; finished tasks stay in the results file.

Before a real run it refuses to start when the app's server reports an active run, when no model is loaded, and when the app is
set to a cloud provider unless you pass `--allow-cloud`.

To compare two versions of the pipeline: run the task set on each version, then
`npm run eval -- score <runIds of version A> <runIds of version B>` per task, or compare the `means` of the two result files.
Do not edit a task's wording between the two; add a new task instead.

### How long does it take

Unmeasured for this task set. The only evidence is the earlier runs in `runs/` on the same machine with the local
`qwen3.6-35b-a3b` model: finished runs of the standard depth took about 95 to 125 minutes for 2 to 3 rounds. If the six tasks
behave alike, a full set is roughly 10 to 12 hours, and at the default limits (4 rounds, 150 minutes) it cannot exceed 15
hours. Plan an evening and an overnight. `--rounds 2` roughly halves it. The judge adds one model call per sampled sentence
(30 by default), a few minutes per run on a local model.

## Accuracy on known questions

The metrics above say whether a report is cited and covers its angles, not whether its answer is right. `npm run accuracy`
measures that on short factual questions with one known answer, the shape of
[SimpleQA](https://openai.com/index/introducing-simpleqa/):

```
npm run accuracy -- --questions simple_qa_test_set.csv --n 50      50 questions of SimpleQA, seed 1
npm run accuracy -- --n 12                                          the 12 questions that ship with the project
npm run accuracy -- --help
```

SimpleQA is not part of this project. Download `simple_qa_test_set.csv` yourself (the address is in `--help`) and pass it
with `--questions`. A CSV with `question` and `answer` columns, JSON and JSON lines work too. `eval/accuracy-sample.json`
holds 12 questions written for this project; they show that the command works and are too few for a number worth quoting.

What happens for each question:

1. The question becomes the task of a quick run: one round, a one-page summary, no waiting for the requester, at most 15
   minutes (`--rounds`, `--minutes`). The runs go one after another, on the model and the search engine the app is set to.
2. The report, without its Sources list, is given to a grader model together with the known answer. It replies correct,
   incorrect or not attempted, with the same three classes as SimpleQA: an answer that names the right fact and a wrong one
   is incorrect, and "it could not be found" is not attempted.
3. The result file `eval/results/accuracy-<time>.json` is written after every question, so an evaluation that is
   interrupted keeps what it has. Ctrl+C stops after the current question.

The numbers: **correct** of all graded questions; **correct when it answers** (correct of correct plus incorrect), which is
the one to read for "can I trust an answer it commits to"; their harmonic mean, the F-score SimpleQA reports; and the share
of answers that contain the known answer word for word, which needs no model and is a floor for the grade.

Read them with this in mind:

- By default the grader is the model that answered. It grades against the known answer, not from its own knowledge, but a
  small model misjudges some cases. `--grader-model` and `--grader-provider` set a stronger one.
- The result depends on the search engine as much as on the model. A blocked search gives "not attempted", not "incorrect".
  The result file records the engines in use.
- SimpleQA was built from questions that models got wrong without a search. A research team with a search engine should do
  much better than a bare model; compare a result only with other results that had search.
- A question takes minutes on a local model, so a full pass over SimpleQA's 4,326 questions is days of model time. A seeded
  sample of 50 to 200 gives a number with a wide margin: at 100 questions and 80 % correct, about plus or minus 8 points.

### Results

No result worth quoting has been published yet. The one real pass so far was a check that the command works end to end:

| Model | Question set | Graded | Correct | Correct when it answers | Not attempted | Search | Rounds | Date |
|---|---|---|---|---|---|---|---|---|
| unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M (Splash) | smoke-12, 3 questions | 3 | 3 | 3 of 3 | 0 | searxng > ddg | 1 | 2026-12-11 |

Three easy questions say nothing about accuracy. What the pass does show: a question takes 8 to 10 minutes on this model
(median 565 s), so 100 questions are about 16 hours. SimpleQA itself has not been run.
