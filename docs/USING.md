# Using the app

- [Starting a run](#starting-a-run)
- [Working with the team](#working-with-the-team)
- [What a run leaves behind](#what-a-run-leaves-behind)
- [How a run works](#how-a-run-works)
- [The Settings page](#the-settings-page)
- [Your notes on a report](#your-notes-on-a-report)

## Starting a run

The **New research** form holds only what you decide for one run:

- **The task**: what you want to find out.
- **Your context**: what the team cannot know, such as budget, region, team size or the tools you
  already use. The team treats it as fact and marks it in the report as coming from you.
- **Your documents**: the full path of a folder with PDFs, Markdown, text or HTML files (up to 200
  files, sub-folders included). The team reads the folder when the run starts and says how many
  files it could use. For every question the scouts first look for the passages that match it (a folder
  of up to 8 passages is read whole, match or not) and save notes from them, with a quote, like from a web page; the report cites them and the Sources
  list names the file and the part. Nothing is uploaded or indexed; with a cloud model the passages
  a scout reads are sent to that provider like any page text. PDFs need a text layer (a scan
  without one is skipped) and are read with `pdftotext` when it is installed, else with macOS's own
  PDF reader.
- **Focus**: for each of six angles (what others do, studies and reports, new tools and technology,
  where it is heading, costs and prices, legal and risks) you can ask the team to go deeper or to
  keep it brief. The choice is remembered for the next run.
- **Result**: a full report, a one-page summary (the recommendation and at most three short
  sections) or a comparison table (the options as rows, with the source of every cell). Say what
  you want to know in the task and choose the shape here. A full report whose task asks for a
  comparison table gets the table as one more section. Whatever you choose, the report does not
  open with background or close with "future research".
- **Depth**, and under **Advanced** the number of rounds, the minutes and how long the team waits
  for your answers.

While a run is working, **Add to queue** puts the task in a queue under the form. The queued runs
start one after another as each run finishes, so several can go through a night. A run from the
queue does not wait for your answers at its start: it writes down its assumptions and goes on. If
its turn comes and it cannot start (no model is loaded, for example), it stays first in the queue
with the reason and is tried again every minute. A paused run does not start the queue; the queue
goes on when that run is resumed and finishes, or is stopped. The queue is kept across a restart
and waits there until you press **Start the queue now**.

To run an earlier task again, use **Start again**: it is in each row of the library, under the task
on a report, and at the end of a run that stopped early or failed. It opens this form with that
run's task, context, depth, focus and its own rounds and minutes filled in. Nothing starts until you
press **Start**, so you can change the task first. How long the team waits for your answers and the
mock switch are not copied.

## Working with the team

- **At the start:** the editor may ask a few questions whose answers would change the result, each
  with the reason it matters and suggested answers you can pick with one click.
- **If you are away:** nothing waits for you for long. The team writes down the assumption it made
  instead, and the report lists every assumption so you can see what to correct.
- **During the run:** open any note and mark it as wrong, important or worth following up. The
  editor decides what that changes, and it can send the team into another round.
- **Questions about public facts:** the scouts look those up themselves. If one reaches your desk
  anyway, it says that the team searched and could not find it.
- **Pause:** **Pause** in the live view lets the team finish the step it is in and then stops the
  work without ending the run. A model the app loaded itself is unloaded, so the computer is free.
  **Resume** goes on from the same step with the same notes; the time limit counts only the time
  worked. A paused run is in the library under *Running or paused*, and another run can be started
  meanwhile. Closing the app pauses the active run too, and a run that was cut off by a crash or a
  restart is found paused the next time, not lost. If the model server goes away in the middle of a
  run, the run pauses and says so. **Stop** on a paused run ends it with the report it has.
- **After the run:** continue a finished report with new instructions instead of starting over.

**Your desk** is the one place for the team's questions, your answers, the assumptions it made and
everything you told it.

## What a run leaves behind

- **A cited report.** Every claim points to a numbered source, and a "What we could not find out"
  section says where the team came up empty.
- **The drawer.** Every note the scouts saved, with its source, a quote and the skeptic's verdict
  (keep, weak or reject). You can check any sentence of the report against the note behind it.
- **A work log.** Round by round: who searched for what, which pages were read, what was kept and why.
- **The office.** A live pixel-art view of the team. Agents walk to the drawer, wait for each
  other, and get bored when they have nothing to do. Any finished run can be replayed.

Each run is one folder in `runs/<id>/` with its events, notes and report.

## How a run works

1. The team first searches for your task as you wrote it (the first look) and shows the first
   results in the feed. The editor's questions to you and the plan come from those results, not
   from what the model remembers. The editor then splits the task into questions across six angles:
   practice, research, technology, forecast, economics and risks. A task that asks who or what one
   named thing is ("Who is ...?", "What is ...?") is a lookup instead: one to three questions about
   that subject, no six angles, plain searches for the name, and a short report that lists namesakes
   as separate candidates. For a person or a company you know, say where they work or in which town;
   the team puts that next to the name when it searches.
   The report is in the language of your task, including its fixed headings such as "Recommendation"
   and "Sources" (English, Slovak, Czech and German; other languages keep these few words in English).
2. The scouts search, read pages and save notes. Each note needs a source and a quote. After its
   questions each scout may ask up to two follow-up questions about something one of its own notes
   revealed, and researches them in the same round.
3. The skeptic checks every note: is it on topic, is it a duplicate, can the claim be checked?
4. The editor outlines and writes the report section by section, citing only notes from the drawer.
   Sentences that repeat an earlier section are removed. Then the skeptic looks for good notes the
   draft left out (a new fact, a contradiction) and the editor works up to three of them in.
5. The reader lists terms a newcomer would not understand; they are explained at the end.
6. The judge scores the report from 0 to 10 and lists what is missing. Below 8, the next round goes
   after the gaps. A gap the team fails to close twice is given up and listed in the report.

If web search is blocked and almost every query comes back empty, the run stops and says so
instead of writing a report from nothing.

All roles take turns on one model, so a single local model is enough. The details are in
[PROTOCOL.md](PROTOCOL.md).

## The Settings page

Open **Settings** in the sidebar. The sidebar itself only shows status (the model and the search
engine). The page has four sections:

- **Model**: where the model runs (this computer, OpenAI, Gemini or Claude) and which model. On
  this computer: LM Studio or Splash, the model to load, Connect and Disconnect, and the model
  recommended for your Mac. In the cloud: add, replace or remove your API key and choose a model.
  Two optional fields apply to every model call, local or cloud. **Temperature**: leave it empty and
  the team uses its own (low for checking and planning, a little higher for writing); set a number
  only if your model recommends one. **Longest reply**: the most tokens the model may write in one
  reply; a low number cuts replies short. The context window stays where you start the model server.
- **Search**: the engine (SearXNG, Brave Search or DuckDuckGo), the Brave Search key, whether another engine is used when one fails, and whether arXiv, OpenAlex and Hacker News are
  searched too.
- **Team**: the names of the six agents, your name, and how long the team waits for your answers.
- **Research steps**: follow-up questions (0 to 2), the look for unused findings, and scouts
  working in parallel.

Changes are saved as you make them. Where they are stored and what can only be set in a file is in
[SETUP.md](SETUP.md#configuration-file).

## Your notes on a report

Open a report from the library and select some text: **Highlight** marks it, **Add note** marks it
and opens a note field. Click a highlight to change its note or colour or to remove it. The small
note button next to a section heading writes a note on the whole section, and **My notes** in the
toolbar opens a list of everything you added (click an entry to jump to it), with a field for the
report as a whole. Everything is saved as you type.

These are your notes: they never change the report or the research (not to be mixed up with the
source notes the scouts save, `n001` and so on, which open from the citations).

Where the files live, next to the report in `runs/<id>/`:

- `annotations.json`: what the app reads back. It anchors each highlight by its text, not by
  position, so it finds its place again when the report is written again. A highlight whose text
  is gone stays in the list under "Not found in this version".
- `notes.md`: a readable Markdown file of your notes by section, rewritten on every change.

Two downloads in the toolbar (**Export notes**): **Download my notes (.md)** is `notes.md`;
**Download report with my notes (.md)** is the report with `==highlights==` (the common Markdown
highlight extension) and your notes inserted after their paragraphs as quotes starting with
"Note:". Printing a report prints the highlights; the My notes list has a switch to print your
notes with them. Deleting a report deletes its notes.
