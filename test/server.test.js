import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../src/server/app.js';

const ROOM_CONFIG = { graceMs: 150, lonelyMs: 150, resultMs: 20, idleMs: 60_000 };
let server;
let url;

before(async () => {
  server = createServer({ room: ROOM_CONFIG });
  const port = await server.listen(0);
  url = `http://localhost:${port}`;
});

after(async () => {
  await server.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  s.states = [];
  s.on('state', (st) => {
    s.state = st;
    s.states.push(st);
  });
  s.req = async (ev, msg = {}) => s.emitWithAck(ev, msg);
  return new Promise((resolve) => s.on('connect', () => resolve(s)));
}

async function waitFor(pred, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

async function roomWith(n) {
  const host = await client();
  const res = await host.req('room:create', { name: 'P0' });
  assert.equal(res.ok, true);
  const cs = [host];
  for (let i = 1; i < n; i++) {
    const c = await client();
    const r = await c.req('room:join', { code: res.code.toLowerCase(), name: 'P' + i });
    assert.equal(r.ok, true, JSON.stringify(r));
    c.token = r.token;
    cs.push(c);
  }
  host.token = res.token;
  await waitFor(() => cs.every((c) => c.state?.members.length === n));
  return { code: res.code, cs };
}

const closeAll = (cs) => cs.forEach((c) => c.close());

function chooseAction(o, rnd) {
  const pick = [];
  if (o.hit) pick.push({ type: 'hit' });
  if (o.stay) pick.push({ type: 'stay' }, { type: 'stay' });
  if (o.check) pick.push({ type: 'check' });
  if (o.call) pick.push({ type: 'call' });
  if (o.bet) pick.push({ type: 'bet', amount: Math.min(Math.floor(o.maxTo / 10) * 10, 10 * (1 + Math.floor(rnd() * 5))) });
  if (o.raise) pick.push({ type: 'raise', amount: o.minRaiseTo });
  if (o.allin && rnd() < 0.2) pick.push({ type: 'allin' });
  if (o.fold && rnd() < 0.2) pick.push({ type: 'fold' });
  return pick[Math.floor(rnd() * pick.length)];
}

function assertNoLeak(state) {
  const g = state.game;
  if (!g) return;
  if (g.phase === 'result' || g.phase === 'gameover') return;
  for (const s of g.seats) {
    if (s.id !== state.me) {
      assert.ok(s.hand == null, '공개 전 상대 카드가 보이면 안 된다');
      assert.ok(s.total == null, '공개 전 상대 합계가 보이면 안 된다');
    }
  }
  assert.equal(JSON.stringify(state).includes('"deck"'), false);
  assert.equal(JSON.stringify(state).includes('token'), false);
}

test('3명이 방을 만들고 들어와서 게임을 끝까지 진행한다', async () => {
  const { cs } = await roomWith(3);
  const [host] = cs;
  assert.equal(host.state.hostId, host.state.me);
  const start = await host.req('room:start');
  assert.equal(start.ok, true);
  await waitFor(() => cs.every((c) => c.state.status === 'playing'));

  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let steps = 0;
  while (cs[0].state.status === 'playing' && steps < 5000) {
    const actor = cs.find((c) => c.state.game?.turn === c.state.me && c.state.game.options);
    if (!actor) {
      await sleep(3);
      continue;
    }
    const a = chooseAction(actor.state.game.options, rnd);
    const res = await actor.req('game:act', { ...a, seq: actor.state.seq });
    if (!res.ok && res.error.code !== 'STALE') assert.fail(JSON.stringify({ a, res, o: actor.state.game.options }));
    steps++;
  }
  await waitFor(() => cs.every((c) => c.state.status === 'ended'), 5000);
  const g = cs[0].state.game;
  assert.equal(g.phase, 'gameover');
  const total = g.seats.reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 1500);
  assert.equal(g.seats.find((s) => s.id === g.winner).chips, 1500);
  for (const c of cs) c.states.forEach(assertNoLeak);

  // 방장이 대기실로 되돌린다
  const back = await host.req('room:lobby');
  assert.equal(back.ok, true);
  await waitFor(() => cs.every((c) => c.state.status === 'lobby'));
  closeAll(cs);
});

test('입장 검증: 없는 코드, 같은 닉네임, 빈 닉네임, 7번째, 진행 중 입장, 방장 아닌 시작, 1명 시작', async () => {
  const a = await client();
  assert.equal((await a.req('room:join', { code: 'ZZZZZZ', name: 'x' })).error.code, 'NO_ROOM');
  const { code } = await a.req('room:create', { name: '하나' });
  assert.equal((await a.req('room:start')).error.code, 'NOT_ENOUGH_PLAYERS');

  const others = [];
  const dup = await client();
  assert.equal((await dup.req('room:join', { code, name: '하나' })).error.code, 'NAME_TAKEN');
  assert.equal((await dup.req('room:join', { code, name: '   ' })).error.code, 'BAD_NAME');
  others.push(dup);
  for (let i = 2; i <= 6; i++) {
    const c = i === 2 ? dup : await client();
    assert.equal((await c.req('room:join', { code, name: 'n' + i })).ok, true);
    if (i !== 2) others.push(c);
  }
  const seventh = await client();
  assert.equal((await seventh.req('room:join', { code, name: 'n7' })).error.code, 'FULL');
  assert.equal((await dup.req('room:start')).error.code, 'NOT_HOST');
  assert.equal((await a.req('room:start')).ok, true);
  await others[0].req('room:leave');
  const late = await client();
  assert.equal((await late.req('room:join', { code, name: 'late' })).error.code, 'IN_PROGRESS');
  closeAll([a, ...others, seventh, late]);
});

test('중복 입력과 다른 사람 차례의 입력을 거부한다', async () => {
  const { cs } = await roomWith(2);
  await cs[0].req('room:start');
  await waitFor(() => cs.every((c) => c.state.game));
  const turnId = cs[0].state.game.turn;
  const me = cs.find((c) => c.state.me === turnId);
  const other = cs.find((c) => c.state.me !== turnId);
  const seq = me.state.seq;
  assert.equal((await other.req('game:act', { type: 'check', seq })).error.code, 'NOT_YOUR_TURN');
  const [r1, r2] = await Promise.all([
    me.req('game:act', { type: 'check', seq }),
    me.req('game:act', { type: 'check', seq }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.error.code, 'STALE');
  assert.equal((await other.req('game:act', { type: 'bet', amount: 15, seq: seq + 1 })).error.code, 'BAD_AMOUNT');
  closeAll(cs);
});

test('연결이 끊겨도 30초 안에 돌아오면 같은 자리와 손패를 되찾는다', async () => {
  const { code, cs } = await roomWith(3);
  await cs[0].req('room:start');
  await waitFor(() => cs.every((c) => c.state.game));
  const b = cs[1];
  const handBefore = b.state.game.seats.find((s) => s.id === b.state.me).hand;
  const id = b.state.me;
  b.close();
  await waitFor(() => cs[0].state.members.find((m) => m.id === id).connected === false);
  const b2 = await client();
  const r = await b2.req('room:resume', { code, token: b.token });
  assert.equal(r.ok, true);
  await waitFor(() => b2.state?.game);
  assert.equal(b2.state.me, id);
  assert.deepEqual(b2.state.game.seats.find((s) => s.id === id).hand, handBefore);
  assert.equal(cs[0].state.members.find((m) => m.id === id).connected, true);
  // 잘못된 토큰은 거부
  const x = await client();
  assert.equal((await x.req('room:resume', { code, token: 'nope' })).error.code, 'NO_SEAT');
  closeAll([cs[0], cs[2], b2, x]);
});

test('P6: 끊긴 사람의 차례는 유예 시간이 지나면 자동으로 체크 또는 폴드한다', async () => {
  const { cs } = await roomWith(3);
  await cs[0].req('room:start');
  await waitFor(() => cs.every((c) => c.state.game));
  const turnId = cs[0].state.game.turn;
  const gone = cs.find((c) => c.state.me === turnId);
  const rest = cs.filter((c) => c !== gone);
  gone.close();
  await waitFor(() => rest[0].state.game.turn !== turnId, 2000);
  const seat = rest[0].state.game.seats.find((s) => s.id === turnId);
  assert.equal(seat.lastAction, 'check');
  assert.equal(rest[0].state.members.find((m) => m.id === turnId).away, true);
  closeAll(rest);
});

test('방장이 나가면 다른 참가자가 방장이 된다 (대기실)', async () => {
  const { cs } = await roomWith(3);
  const hostId = cs[0].state.me;
  await cs[0].req('room:leave');
  await waitFor(() => cs[1].state.hostId !== hostId);
  assert.equal(cs[1].state.hostId, cs[1].state.me);
  assert.equal(cs[1].state.members.length, 2);
  closeAll(cs);
});

test('방장이 게임 중 연결이 끊기면 연결된 사람에게 방장이 넘어간다', async () => {
  const { cs } = await roomWith(3);
  await cs[0].req('room:start');
  await waitFor(() => cs.every((c) => c.state.game));
  const hostId = cs[0].state.me;
  cs[0].close();
  await waitFor(() => cs[1].state.hostId !== hostId);
  closeAll(cs);
});

test('P7: 연결된 사람이 1명만 남으면 유예 후 게임을 끝내고 칩이 가장 많은 사람을 우승자로 표시한다', async () => {
  const { cs } = await roomWith(2);
  await cs[0].req('room:start');
  await waitFor(() => cs.every((c) => c.state.game));
  cs[1].close();
  await waitFor(() => cs[0].state.status === 'ended', 3000);
  const g = cs[0].state.game;
  assert.equal(g.forced, true);
  assert.equal(g.phase, 'gameover');
  assert.equal(g.seats.reduce((s, x) => s + x.chips, 0), 1000);
  closeAll(cs);
});

test('모두 나가면 방이 정리된다', async () => {
  const { code, cs } = await roomWith(2);
  await cs[0].req('room:leave');
  await cs[1].req('room:leave');
  await waitFor(() => !server.rooms.has(code));
  closeAll(cs);
});
