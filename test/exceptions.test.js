// 예외 상황 테스트: 재접속, 다른 창 접속, 자리 비움, 퇴장, 잘못된 입력, 방 정리
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../src/server/app.js';

const GRACE = 200;
let server;
let url;

before(async () => {
  server = createServer({ room: { graceMs: GRACE, lonelyMs: GRACE, resultMs: 20, idleMs: 60_000 } });
  url = `http://localhost:${await server.listen(0)}`;
});
after(() => server.close());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function client(u = url) {
  const s = connect(u, { transports: ['websocket'], forceNew: true, reconnection: false });
  s.on('state', (st) => (s.state = st));
  s.req = (ev, msg = {}) => s.emitWithAck(ev, msg);
  await new Promise((r) => s.on('connect', r));
  return s;
}

async function waitFor(pred, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

async function roomWith(n, u = url) {
  const cs = [];
  let code;
  for (let i = 0; i < n; i++) {
    const c = await client(u);
    const r = i === 0 ? await c.req('room:create', { name: 'P0' }) : await c.req('room:join', { code, name: 'P' + i });
    assert.equal(r.ok, true, JSON.stringify(r));
    code = r.code;
    c.token = r.token;
    c.pid = r.id;
    cs.push(c);
  }
  await waitFor(() => cs.every((c) => c.state?.members.length === n));
  return { code, cs };
}

async function started(n) {
  const room = await roomWith(n);
  await room.cs[0].req('room:start');
  await waitFor(() => room.cs.every((c) => c.state?.game));
  return room;
}

const byId = (cs, id) => cs.find((c) => c.state?.me === id);
const closeAll = (cs) => cs.forEach((c) => c.connected && c.close());

test('같은 자리로 다른 창이 접속하면 예전 창은 밀려나고, 예전 창이 닫혀도 연결 끊김으로 처리하지 않는다', async () => {
  const { code, cs } = await started(2);
  const old = cs[1];
  let replaced = false;
  old.on('replaced', () => (replaced = true));
  const tab2 = await client();
  assert.equal((await tab2.req('room:resume', { code, token: old.token })).ok, true);
  await waitFor(() => replaced);
  const r = await old.req('game:act', { type: 'check', seq: old.state.seq });
  assert.equal(r.error.code, 'REPLACED');
  old.close();
  await sleep(GRACE + 100);
  const me = tab2.state.members.find((m) => m.id === old.pid);
  assert.equal(me.connected, true);
  assert.equal(me.away, false);
  closeAll([cs[0], tab2]);
});

test('유예 시간 전에는 자동 행동하지 않고, 지나면 자동 행동한다', async () => {
  const { cs } = await started(3);
  const turn = cs[0].state.game.turn;
  const gone = byId(cs, turn);
  const rest = cs.filter((c) => c !== gone);
  gone.close();
  await sleep(GRACE / 3);
  assert.equal(rest[0].state.game.turn, turn, '유예 시간 전에는 차례가 그대로');
  await waitFor(() => rest[0].state.game.turn !== turn, GRACE * 5);
  closeAll(rest);
});

test('자리를 비운 뒤 돌아오면 다시 직접 행동한다', async () => {
  const { code, cs } = await started(3);
  const turn = cs[0].state.game.turn;
  const gone = byId(cs, turn);
  const rest = cs.filter((c) => c !== gone);
  gone.close();
  await waitFor(() => rest[0].state.members.find((m) => m.id === turn).away, GRACE * 5);
  const back = await client();
  assert.equal((await back.req('room:resume', { code, token: gone.token })).ok, true);
  await waitFor(() => back.state?.game);
  assert.equal(back.state.members.find((m) => m.id === turn).away, false);
  // 이후 back의 차례가 오면 자동으로 넘어가지 않는다
  const all = [...rest, back];
  for (let i = 0; i < 20; i++) {
    const g = back.state.game;
    if (g.turn === turn) break;
    const actor = byId(all, g.turn);
    const t = actor.state.game.options?.check ? 'check' : actor.state.game.options?.stay ? 'stay' : 'call';
    if (actor.state.game.options) await actor.req('game:act', { type: t, seq: actor.state.seq });
    await sleep(10);
  }
  if (back.state.game.turn === turn) {
    await sleep(GRACE + 50);
    assert.equal(back.state.game.turn, turn, '돌아온 사람의 차례는 자동으로 넘어가지 않는다');
  }
  closeAll(all);
});

test('게임 중 나간 사람은 계속 자동 처리되고, 남은 사람끼리 게임을 끝낼 수 있다', async () => {
  const { cs } = await started(3);
  const leaver = cs[2];
  await leaver.req('room:leave');
  const rest = cs.slice(0, 2);
  await waitFor(() => rest[0].state.members.find((m) => m.id === leaver.pid)?.left);
  let steps = 0;
  while (rest[0].state.status === 'playing' && steps < 3000) {
    const actor = rest.find((c) => c.state.game.turn === c.state.me && c.state.game.options);
    if (!actor) {
      await sleep(3);
      continue;
    }
    const o = actor.state.game.options;
    const a = o.stay ? { type: 'stay' } : o.allin ? { type: 'allin' } : o.call ? { type: 'call' } : { type: 'check' };
    await actor.req('game:act', { ...a, seq: actor.state.seq });
    steps++;
  }
  await waitFor(() => rest[0].state.status === 'ended', 5000);
  const g = rest[0].state.game;
  assert.equal(g.seats.reduce((s, x) => s + x.chips, 0), 1500);
  closeAll(cs);
});

test('대기실에서 유예 시간 넘게 끊기면 명단에서 빠진다', async () => {
  const { cs } = await roomWith(3);
  const gone = cs[2];
  gone.close();
  await waitFor(() => cs[0].state.members.length === 2, GRACE * 5);
  closeAll(cs);
});

test('잘못된 입력에도 서버가 멈추지 않는다', async () => {
  const { cs } = await started(2);
  const actor = byId(cs, cs[0].state.game.turn);
  const seq = actor.state.seq;
  assert.equal((await actor.req('game:act', { type: 'bet', amount: 'abc', seq })).error.code, 'BAD_AMOUNT');
  assert.equal((await actor.req('game:act', { type: 'bet', amount: 10.5, seq })).error.code, 'BAD_AMOUNT');
  assert.equal((await actor.req('game:act', { type: 'bet', amount: -10, seq })).error.code, 'BAD_AMOUNT');
  assert.equal((await actor.req('game:act', { type: 'xyz', seq })).error.code, 'BAD_ACTION');
  assert.equal((await actor.req('game:act', { type: 'check' })).error.code, 'STALE');
  assert.equal((await actor.req('game:act', null)).error.code, 'STALE');
  assert.equal((await actor.req('room:create', { name: 'x'.repeat(13) })).error.code, 'BAD_NAME');
  // 방에 들어가지 않은 소켓
  const stranger = await client();
  assert.equal((await stranger.req('game:act', { type: 'check', seq })).error.code, 'NO_ROOM');
  assert.equal((await stranger.req('room:start')).error.code, 'NO_ROOM');
  // 여전히 정상 진행
  assert.equal((await actor.req('game:act', { type: 'check', seq })).ok, true);
  closeAll([...cs, stranger]);
});

test('대기실에서 방장 연결이 끊기면 바로 연결된 사람에게 방장이 넘어간다', async () => {
  const { cs } = await roomWith(2);
  const hostId = cs[0].pid;
  cs[0].close();
  await waitFor(() => cs[1].state.hostId !== hostId, 1000);
  closeAll(cs);
});

test('아무 행동이 없는 방은 정리된다', async () => {
  const s2 = createServer({ room: { graceMs: 1000, lonelyMs: 1000, resultMs: 20, idleMs: 150 } });
  const u = `http://localhost:${await s2.listen(0)}`;
  const { code, cs } = await roomWith(2, u);
  assert.equal(s2.rooms.has(code), true);
  await waitFor(() => !s2.rooms.has(code), 2000);
  closeAll(cs);
  await s2.close();
});
