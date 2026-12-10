import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applyEvent } from '../web/state.js';
import { assignDesigns, newFold, foldOffice, planTargets, humanLine, pickBubbles } from '../web/iso-plan.js';
import { createWalkGrid, pathLength } from '../web/iso-path.js';
import { DESKS, ISLAND, HUMAN, SPOTS, GX, GY } from '../web/iso-room.js';

let seq = 0;
const ev = (type: string, data: Record<string, unknown> = {}, agent?: string) => ({ seq: ++seq, ts: new Date(Date.parse('2026-01-01T10:00:00Z') + seq * 1000).toISOString(), runId: 'r', type, agent, data });
function play(events: ReturnType<typeof ev>[]) {
  let s = initialState();
  const f = newFold();
  for (const e of events) { s = applyEvent(s, e); foldOffice(f, e); }
  return { s, f };
}
const start = () => ev('run.started', { question: 'q', maxRounds: 2 });

test('office: every default agent gets its own desk, extra agents stand', () => {
  const { s } = play([start()]);
  const d = assignDesigns(s.agents);
  assert.deepEqual(new Set(Object.values(d)).size, s.agents.length);
  assert.equal(d['scout-a'], 'scoutA');
  assert.equal(d.editor, 'editor');
  const more = assignDesigns([...s.agents, { id: 'x', name: 'X', role: 'scout' }]);
  assert.equal(more.x, null);
  const renamed = assignDesigns([{ id: 'a1', role: 'scout' }, { id: 'a2', role: 'judge' }]);
  assert.equal(renamed.a1, 'scoutA');
  assert.equal(renamed.a2, 'judge');
});

test('office: places from the state map onto the room', () => {
  seq = 0;
  const { s, f } = play([
    start(),
    ev('round.started', { round: 1, questions: ['a', 'b'] }),
    ev('agent.moved', { to: 'internet' }, 'scout-a'),
    ev('agent.moved', { to: 'drawer' }, 'scout-b'),
    ev('agent.moved', { to: 'table' }, 'skeptic'),
    ev('agent.moved', { to: 'board' }, 'judge'),
    ev('agent.moved', { to: 'desk:editor' }, 'reader'),
  ]);
  const d = assignDesigns(s.agents);
  const t = planTargets(s, f, d);
  const desk = (id: string) => DESKS.find((q) => q.id === id)!;
  assert.equal(t['scout-a'].seated, true);
  assert.deepEqual([t['scout-a'].x, t['scout-a'].y], [desk('scoutA').seat.x, desk('scoutA').seat.y]);
  assert.deepEqual([t['scout-b'].x, t['scout-b'].y], SPOTS.drawer[0].slice(0, 2));
  assert.equal(t['scout-b'].pose, 'file');
  assert.deepEqual([t.skeptic.x, t.skeptic.y], SPOTS.table[0].slice(0, 2));
  assert.deepEqual([t.judge.x, t.judge.y], SPOTS.board[0].slice(0, 2));
  assert.equal(t.reader.place, 'desk:editor');
  assert.equal(t.reader.pose, 'page');
  assert.equal(t.reader.seated, false);
  // two at the same place get different spots
  const two = planTargets({ ...s, agentStates: { ...s.agentStates, 'scout-a': { ...s.agentStates['scout-a'], place: 'drawer' } } }, f, d);
  assert.notDeepEqual([two['scout-a'].x, two['scout-a'].y], [two['scout-b'].x, two['scout-b'].y]);
});

test('office: a finished run puts everybody back at their desk', () => {
  seq = 0;
  const { s, f } = play([start(), ev('agent.moved', { to: 'board' }, 'judge'), ev('run.finished', { reason: 'done' })]);
  const t = planTargets(s, f, assignDesigns(s.agents));
  for (const a of s.agents) assert.equal(t[a.id].seated, true, a.id);
  assert.equal(f.phase, 5);
});

test('office: the fold follows the steps of a round and the verdict', () => {
  seq = 0;
  const { f } = play([
    start(),
    ev('round.started', { round: 1 }),
    ev('agent.status', { text: 'Checking the drawer for unused notes' }, 'skeptic'),
  ]);
  assert.equal(f.phase, 1);
  assert.equal(f.drawerCheck.skeptic, true);
  foldOffice(f, ev('notes.unused', { picked: [] }, 'skeptic'));
  assert.equal(f.drawerCheck.skeptic, undefined);
  foldOffice(f, ev('agent.moved', { to: 'desk:editor' }, 'editor'));
  assert.equal(f.phase, 3);
  foldOffice(f, ev('judge.verdict', { score: 7, done: false, round: 1 }, 'judge'));
  assert.deepEqual(f.verdict, { score: 7, done: false, stale: false });
  foldOffice(f, ev('round.started', { round: 2 }));
  assert.equal(f.verdict.stale, true);
  assert.equal(f.phase, 1);
});

test('office: bubbles and the human line', () => {
  assert.equal(humanLine({ openCount: 2 }), '2 questions for you');
  assert.equal(humanLine({ openCount: 0, waiting: { until: new Date(Date.now() + 61_500).toISOString() } }).startsWith('team waits 1:0'), true);
  assert.equal(humanLine({}), '');
  const b = pickBubbles([
    { id: 'a', text: 'x', pri: 1, at: 5 }, { id: 'b', text: 'y', pri: 4, at: 1 }, { id: 'a', text: 'z', pri: 4, at: 2 },
    { id: 'c', text: 'w', pri: 2, at: 1 }, { id: 'd', text: '', pri: 9, at: 1 },
  ], 3);
  assert.deepEqual(b.map((q) => q.id + q.text), ['az', 'by', 'cw']);
});

test('office: walks go round the island and the chairs, never through them', () => {
  const rects: number[][] = [[ISLAND.x0, ISLAND.y0, ISLAND.x0 + ISLAND.len * 3, ISLAND.y0 + ISLAND.dep * 2], [HUMAN.x0, HUMAN.y0, HUMAN.x0 + HUMAN.sx, HUMAN.y0 + HUMAN.sy]];
  for (const d of DESKS) rects.push([d.seat.x - 0.24, d.seat.y - 0.24, d.seat.x + 0.24, d.seat.y + 0.24]);
  const g = createWalkGrid(rects as [number, number, number, number][], { gx: GX, gy: GY });
  const from = DESKS.find((d) => d.id === 'scoutA')!.seat, to = SPOTS.drawer[0];
  const p = g.findPath([from.x, from.y], [to[0] as number, to[1] as number]);
  assert.ok(p.length > 2, 'needs to go round');
  const inIsland = (x: number, y: number) => x > rects[0][0] && x < rects[0][2] && y > rects[0][1] && y < rects[0][3];
  for (let i = 1; i < p.length; i++) {
    for (let s = 0; s <= 20; s++) {
      const x = p[i - 1][0] + (p[i][0] - p[i - 1][0]) * s / 20, y = p[i - 1][1] + (p[i][1] - p[i - 1][1]) * s / 20;
      assert.equal(inIsland(x, y), false, `point ${x.toFixed(2)},${y.toFixed(2)} is inside the island`);
    }
  }
  assert.ok(pathLength(p) < 12);
  // all standing spots are reachable floor
  for (const [k, list] of Object.entries(SPOTS)) for (const s of list) assert.ok(g.freeAt(s[0] as number, s[1] as number), `${k} spot ${s} is blocked`);
});
