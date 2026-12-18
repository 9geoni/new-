import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, GameError, PHASE } from '../src/engine/game.js';
import { buildDeck, shuffle } from '../src/engine/deck.js';
import { buildPots, decidePotWinner } from '../src/engine/pots.js';
import { anteForRound, nextAnteRaiseRound } from '../src/engine/constants.js';

// ---------- 도우미 ----------

const names = ['A', 'B', 'C', 'D', 'E', 'F'];
const mkPlayers = (n) => names.slice(0, n).map((id) => ({ id, name: id }));

// 손패를 지정한다. hands: { A: [..3장], B: [...] } (좌석 순서 = 선부터)
// extra: 손패 다음에 나올 카드 (HIT 순서대로). 나머지는 남은 덱으로 채운다.
function deckWith(order, hands, extra = []) {
  const top = [];
  for (let k = 0; k < 3; k++) for (const id of order) top.push(hands[id][k]);
  top.push(...extra);
  const rest = buildDeck();
  for (const v of top) {
    const i = rest.indexOf(v);
    if (i >= 0) rest.splice(i, 1);
  }
  return [...top, ...rest];
}

function game(n, { rounds = {}, chipsById, firstDealer = 0 } = {}) {
  const players = mkPlayers(n);
  return new Game(players, {
    firstDealer,
    chipsById,
    rng: mulberry(1),
    diceFor: (r) => rounds[r]?.target ?? null,
    deckFor: (r) => {
      const spec = rounds[r];
      if (!spec) return null;
      return deckWith(spec.order, spec.hands, spec.extra);
    },
  });
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const chips = (g) => Object.fromEntries(g.players.map((p) => [p.id, p.chips]));
const allCheck = (g) => {
  while (g.phase === PHASE.BET1 || g.phase === PHASE.BET2) g.act(g.r.turn, { type: 'check' });
};
const allStay = (g) => {
  while (g.phase === PHASE.HITSTAY) g.act(g.r.turn, { type: 'stay' });
};
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e instanceof GameError && e.code === code, `expected ${code}`);

// ---------- 상수와 덱 ----------

test('덱은 35장이고 숫자별 장수가 기획서와 같다', () => {
  const d = buildDeck();
  assert.equal(d.length, 35);
  const count = (v) => d.filter((x) => x === v).length;
  assert.deepEqual([7, 6, 5, 4, 3, 2, 1, -1].map(count), [1, 2, 3, 4, 5, 6, 7, 7]);
  assert.equal(shuffle(d, mulberry(3)).length, 35);
});

test('앤티는 5라운드마다 2배가 된다', () => {
  assert.deepEqual([1, 5, 6, 10, 11, 15, 16].map(anteForRound), [10, 10, 20, 20, 40, 40, 80]);
  assert.equal(nextAnteRaiseRound(1), 6);
  assert.equal(nextAnteRaiseRound(5), 6);
  assert.equal(nextAnteRaiseRound(6), 11);
});

// ---------- 라운드 시작 ----------

for (const n of [2, 3, 4, 5, 6]) {
  test(`${n}인: 앤티 10칩을 내고 3장씩 받으며 덱이 ${35 - 3 * n}장 남는다`, () => {
    const g = game(n);
    assert.equal(g.phase, PHASE.BET1);
    for (const p of g.players) {
      assert.equal(p.chips, 490);
      assert.equal(g.rp(p.id).hand.length, 3);
    }
    assert.equal(g.r.deck.length, 35 - 3 * n);
    assert.equal(g.potTotal(), 10 * n);
    assert.ok(g.chipsInvariantOk());
  });
}

test('선은 라운드마다 시계 방향으로 한 자리 옮기고, 배팅과 HIT는 선부터 시작한다', () => {
  const g = game(3, { firstDealer: 1 });
  assert.equal(g.r.turn, 'B');
  allCheck(g);
  assert.equal(g.r.turn, 'B');
  allStay(g);
  allCheck(g);
  g.nextRound();
  assert.equal(g.view('A').dealer, 'C');
  assert.equal(g.r.turn, 'C');
});

// ---------- 판정 ----------

test('목표 이하 최고 합이 팟을 가져간다 (초과한 사람 제외)', () => {
  const order = ['A', 'B', 'C'];
  const g = game(3, { rounds: { 1: { target: 9, order, hands: { A: [3, 3, 2], B: [3, 3, 1], C: [5, 3, 2] } } } });
  allCheck(g);
  allStay(g);
  allCheck(g);
  assert.equal(g.phase, PHASE.RESULT);
  assert.deepEqual(chips(g), { A: 520, B: 490, C: 490 });
  assert.equal(g.carry, 0);
  assert.ok(g.chipsInvariantOk());
});

test('최고 합 동점이면 무승부로 팟을 이월하고, 다음 라운드 승자가 이월분까지 가져간다', () => {
  const order1 = ['A', 'B', 'C'];
  const order2 = ['B', 'C', 'A'];
  const g = game(3, {
    rounds: {
      1: { target: 9, order: order1, hands: { A: [4, 3, 1], B: [4, 2, 2], C: [5, 4, 2] } },
      2: { target: 7, order: order2, hands: { A: [1, 1, 1], B: [2, 2, 3], C: [1, 2, 1] } },
    },
  });
  allCheck(g);
  allStay(g);
  allCheck(g);
  assert.equal(g.carry, 30);
  assert.deepEqual(chips(g), { A: 490, B: 490, C: 490 });
  assert.ok(g.chipsInvariantOk());
  g.nextRound();
  assert.equal(g.potTotal(), 60);
  allCheck(g);
  allStay(g);
  allCheck(g);
  assert.deepEqual(chips(g), { A: 480, B: 540, C: 480 });
  assert.equal(g.carry, 0);
});

test('정확히 맞춘 사람이 여러 명이면 무승부', () => {
  const order = ['A', 'B'];
  const g = game(2, { rounds: { 1: { target: 11, order, hands: { A: [5, 4, 2], B: [6, 4, 1] } } } });
  allCheck(g);
  allStay(g);
  allCheck(g);
  assert.equal(g.carry, 20);
});

test('전원 초과면 무승부', () => {
  const order = ['A', 'B'];
  const g = game(2, { rounds: { 1: { target: 5, order, hands: { A: [5, 4, 2], B: [6, 4, 1] } } } });
  allCheck(g);
  allStay(g);
  allCheck(g);
  assert.equal(g.carry, 20);
});

test('목표를 넘겨도 HIT할 수 있고 -1로 내려올 수 있다', () => {
  const order = ['A', 'B'];
  const g = game(2, { rounds: { 1: { target: 9, order, hands: { A: [5, 3, 2], B: [1, 1, 1] }, extra: [-1] } } });
  allCheck(g);
  g.act('A', { type: 'hit' }); // 10 → 9
  assert.equal(g.r.turn, 'B');
  g.act('B', { type: 'stay' });
  assert.equal(g.r.turn, 'A'); // 한 명 남으면 계속 그 사람 차례
  g.act('A', { type: 'stay' });
  allCheck(g);
  assert.equal(g.r.result.totals.A, 9);
  assert.equal(chips(g).A, 510);
});

test('덱이 바닥나면 HIT/STAY 단계가 끝난다', () => {
  const g = game(2);
  allCheck(g);
  while (g.phase === PHASE.HITSTAY) g.act(g.r.turn, { type: 'hit' });
  assert.equal(g.r.deck.length, 0);
  assert.equal(g.phase, PHASE.BET2);
});

// ---------- 배팅 검증 ----------

test('배팅 금액 검증: 10칩 단위, 가진 칩 이하, 최소 레이즈, 체크 조건, 차례', () => {
  const g = game(3);
  throwsCode(() => g.act('B', { type: 'check' }), 'NOT_YOUR_TURN');
  throwsCode(() => g.act('A', { type: 'bet', amount: 15 }), 'BAD_AMOUNT');
  throwsCode(() => g.act('A', { type: 'bet', amount: 0 }), 'BAD_AMOUNT');
  throwsCode(() => g.act('A', { type: 'bet', amount: 500 }), 'NOT_ENOUGH');
  throwsCode(() => g.act('A', { type: 'call' }), 'BAD_ACTION');
  throwsCode(() => g.act('A', { type: 'raise', amount: 20 }), 'BAD_ACTION');
  throwsCode(() => g.act('A', { type: 'hit' }), 'BAD_ACTION');
  g.act('A', { type: 'bet', amount: 50 });
  throwsCode(() => g.act('B', { type: 'check' }), 'BAD_ACTION');
  throwsCode(() => g.act('B', { type: 'raise', amount: 55 }), 'BAD_AMOUNT');
  throwsCode(() => g.act('B', { type: 'raise', amount: 50 }), 'BAD_AMOUNT');
  g.act('B', { type: 'raise', amount: 60 });
  assert.equal(g.r.bet.currentBet, 60);
  assert.ok(g.chipsInvariantOk());
});

test('레이즈가 나오면 앞서 행동한 사람도 다시 행동한다', () => {
  const g = game(3);
  g.act('A', { type: 'check' });
  g.act('B', { type: 'bet', amount: 30 });
  g.act('C', { type: 'call' });
  assert.equal(g.r.turn, 'A');
  g.act('A', { type: 'raise', amount: 100 });
  assert.equal(g.r.turn, 'B');
  g.act('B', { type: 'call' });
  g.act('C', { type: 'fold' });
  assert.equal(g.phase, PHASE.HITSTAY);
  assert.deepEqual(chips(g), { A: 390, B: 390, C: 460 });
  assert.equal(g.potTotal(), 260); // 앤티 30 + A 100 + B 100 + C 30
  // 폴드한 C는 HIT/STAY에 참여하지 않는다
  g.act('A', { type: 'stay' });
  g.act('B', { type: 'stay' });
  assert.equal(g.phase, PHASE.BET2);
  assert.equal(g.r.turn, 'A');
});

test('아무도 따라오지 않은 금액은 돌려받는다', () => {
  const g = game(3, { chipsById: { A: 500, B: 50, C: 500 } });
  // B는 앤티 후 40칩
  g.act('A', { type: 'bet', amount: 200 });
  g.act('B', { type: 'allin' }); // 40
  g.act('C', { type: 'fold' });
  assert.equal(g.phase, PHASE.HITSTAY);
  assert.equal(chips(g).A, 490 - 40);
  assert.equal(g.rp('A').contributed, 50);
  assert.ok(g.chipsInvariantOk());
});

// ---------- P1: 전원 폴드 ----------

test('P1: 한 명 빼고 모두 폴드하면 남은 사람이 즉시 팟(이월 포함)을 가져가고 카드는 공개되지 않는다', () => {
  const g = game(3);
  g.carry = 0;
  g.act('A', { type: 'bet', amount: 40 });
  g.act('B', { type: 'fold' });
  g.act('C', { type: 'fold' });
  assert.equal(g.phase, PHASE.RESULT);
  assert.equal(g.r.result.reason, 'allFolded');
  assert.deepEqual(chips(g), { A: 520, B: 490, C: 490 });
  const v = g.view('B');
  assert.equal(v.seats[0].hand, null);
  assert.equal(v.result.totals, null);
  // 이긴 사람도 원하면 공개할 수 있다
  assert.equal(g.view('A').options.reveal, true);
  g.act('A', { type: 'reveal' });
  assert.notEqual(g.view('B').seats[0].hand, null);
});

// ---------- 올인과 사이드팟 ----------

test('사이드팟: 올인한 사람은 자기가 낸 만큼의 팟만 가져간다', () => {
  const order = ['A', 'B', 'C'];
  const g = game(3, {
    chipsById: { A: 500, B: 110, C: 500 },
    rounds: { 1: { target: 10, order, hands: { A: [3, 3, 2], B: [4, 3, 3], C: [3, 3, 1] } } },
  });
  // 앤티 후 A 490, B 100, C 490
  g.act('A', { type: 'bet', amount: 200 });
  g.act('B', { type: 'allin' }); // 100
  g.act('C', { type: 'call' }); // 200
  allStay(g);
  // BET2: B는 올인이라 건너뛴다
  assert.equal(g.r.turn, 'A');
  g.act('A', { type: 'bet', amount: 50 });
  g.act('C', { type: 'call' });
  assert.equal(g.phase, PHASE.RESULT);
  const pots = g.r.result.pots;
  // 메인팟: 각자 110 = 330, B 승. 사이드팟: A, C 각 150 = 300, A(8) 승 vs C(7)
  assert.deepEqual(pots.map((p) => [p.amount, p.winner]), [[330, 'B'], [300, 'A']]);
  assert.deepEqual(chips(g), { A: 490 - 250 + 300, B: 330, C: 490 - 250 });
  assert.ok(g.chipsInvariantOk());
});

test('사이드팟: 올인 2명(금액 다름), 올인한 사람이 지는 경우', () => {
  const order = ['A', 'B', 'C', 'D'];
  const g = game(4, {
    chipsById: { A: 60, B: 160, C: 500, D: 500 },
    rounds: { 1: { target: 12, order, hands: { A: [1, 1, 1], B: [2, 2, 1], C: [4, 4, 4], D: [3, 3, 3] } } },
  });
  g.act('A', { type: 'allin' }); // 50
  g.act('B', { type: 'allin' }); // 150
  g.act('C', { type: 'call' }); // 150
  g.act('D', { type: 'call' }); // 150
  allStay(g);
  allCheck(g);
  const pots = g.r.result.pots;
  // 메인: 60*4=240, 사이드1: 100*3=300, C(12) 정확히 승리
  assert.deepEqual(pots.map((p) => [p.amount, p.eligible.length, p.winner]), [[240, 4, 'C'], [300, 3, 'C']]);
  assert.equal(chips(g).C, 500 - 160 + 540);
  // A, B는 칩 0, 이월 없음 → 탈락
  assert.deepEqual(g.eliminationOrder, ['A', 'B']);
  assert.ok(g.chipsInvariantOk());
});

test('사이드팟 중 한 팟만 무승부면 그 팟만 이월한다', () => {
  const order = ['A', 'B', 'C'];
  const g = game(3, {
    chipsById: { A: 60, B: 500, C: 500 },
    rounds: { 1: { target: 9, order, hands: { A: [3, 3, 3], B: [4, 3, 1], C: [5, 2, 1] } } },
  });
  g.act('A', { type: 'allin' }); // 50
  g.act('B', { type: 'raise', amount: 100 });
  g.act('C', { type: 'call' });
  allStay(g);
  allCheck(g);
  // 메인 180: A(9) 승. 사이드 100: B, C 둘 다 8 → 무승부 이월
  assert.deepEqual(g.r.result.pots.map((p) => [p.amount, p.winner]), [[180, 'A'], [100, null]]);
  assert.equal(g.carry, 100);
  assert.ok(g.chipsInvariantOk());
});

test('buildPots: 이월분은 메인팟에 더하고, 폴드한 사람은 자격이 없다', () => {
  const pots = buildPots(
    [
      { id: 'A', amount: 50, folded: false },
      { id: 'B', amount: 100, folded: false },
      { id: 'C', amount: 100, folded: true },
    ],
    40,
  );
  assert.deepEqual(pots, [
    { amount: 190, eligible: ['A', 'B'] },
    { amount: 100, eligible: ['B'] },
  ]);
  assert.equal(decidePotWinner(['A', 'B'], { A: 7, B: 9 }, 8), 'A');
  assert.equal(decidePotWinner(['A', 'B'], { A: 9, B: 9 }, 8), null);
});

// ---------- P2, P4: 칩 부족과 이월 중 칩 0 ----------

test('P2: 앤티를 낼 칩이 부족하면 가진 칩 전부를 내고 올인 상태가 된다', () => {
  const g = game(3, { chipsById: { A: 500, B: 5 * 2 + 0, C: 500 } });
  // B는 10칩 → 앤티 10을 내면 0칩, 올인
  assert.equal(chips(g).B, 0);
  assert.equal(g.rp('B').allIn, true);
  // B는 배팅 차례에서 건너뛴다
  g.act('A', { type: 'check' });
  assert.equal(g.r.turn, 'C');
});

test('P4: 이월 팟이 남아 있으면 칩 0이어도 탈락하지 않고, 다음 라운드에 앤티 없이 참여한다', () => {
  const order1 = ['A', 'B'];
  const order2 = ['B', 'A'];
  const g = game(2, {
    rounds: {
      1: { target: 9, order: order1, hands: { A: [4, 4, 1], B: [5, 3, 1] } },
      2: { target: 9, order: order2, hands: { A: [3, 3, 1], B: [4, 4, 1] } },
    },
  });
  g.act('A', { type: 'allin' });
  g.act('B', { type: 'call' });
  // 둘 다 올인이라 HIT/STAY만 진행
  allStay(g);
  assert.equal(g.phase, PHASE.RESULT);
  assert.equal(g.carry, 1000);
  assert.deepEqual(chips(g), { A: 0, B: 0 });
  assert.deepEqual(g.eliminationOrder, []);
  g.nextRound();
  assert.equal(g.rp('A').contributed, 0);
  assert.equal(g.rp('A').allIn, true);
  assert.equal(g.potTotal(), 1000);
  allStay(g);
  assert.equal(g.phase, PHASE.GAMEOVER);
  assert.equal(g.winnerId, 'B');
  assert.equal(chips(g).B, 1000);
});

// ---------- P5: 폴드한 사람 카드 공개 선택 ----------

test('P5: 폴드한 사람은 결과 단계에서 카드 공개를 선택할 수 있다', () => {
  const g = game(3);
  g.act('A', { type: 'check' });
  g.act('B', { type: 'fold' });
  g.act('C', { type: 'check' });
  allStay(g);
  allCheck(g);
  assert.equal(g.phase, PHASE.RESULT);
  const seatB = (viewer) => g.view(viewer).seats.find((s) => s.id === 'B');
  assert.equal(seatB('A').hand, null);
  assert.equal(g.view('B').options.reveal, true);
  throwsCode(() => g.act('A', { type: 'reveal' }), 'BAD_ACTION');
  g.act('B', { type: 'reveal' });
  assert.equal(seatB('A').hand.length, 3);
});

// ---------- P6: 자동 행동 ----------

test('P6: 자동 행동은 체크할 수 있으면 체크, 아니면 폴드, HIT/STAY에서는 STAY', () => {
  const g = game(3);
  g.autoAct('A');
  assert.equal(g.rp('A').lastAction, 'check');
  g.act('B', { type: 'bet', amount: 20 });
  g.autoAct('C');
  assert.equal(g.rp('C').folded, true);
  g.autoAct('A');
  assert.equal(g.rp('A').folded, true);
  assert.equal(g.phase, PHASE.RESULT); // B만 남음 → P1
});

// ---------- 정보 공개 ----------

test('공개 전에는 상대의 카드 값과 합계, 덱 순서를 보내지 않는다', () => {
  const g = game(3);
  const v = g.view('A');
  const json = JSON.stringify(v);
  assert.equal(json.includes('"deck"'), false);
  for (const s of v.seats) {
    if (s.id === 'A') {
      assert.equal(s.hand.length, 3);
      assert.equal(typeof s.total, 'number');
    } else {
      assert.equal(s.hand, null);
      assert.equal(s.total, null);
      assert.equal(s.cardCount, 3);
    }
  }
  assert.equal(v.result, null);
});

// ---------- 탈락과 종료 ----------

test('탈락한 사람은 다음 라운드에서 빠지고 선도 건너뛴다', () => {
  const order = ['A', 'B', 'C'];
  const g = game(3, {
    chipsById: { A: 500, B: 30, C: 500 },
    rounds: {
      1: { target: 9, order, hands: { A: [3, 3, 3], B: [2, 2, 2], C: [1, 1, 1] } },
    },
  });
  g.act('A', { type: 'bet', amount: 20 });
  g.act('B', { type: 'allin' });
  g.act('C', { type: 'fold' });
  allStay(g);
  allCheck(g);
  assert.equal(g.player('B').out, true);
  g.nextRound();
  assert.deepEqual(g.participants, ['C', 'A']); // 선이 B를 건너뛰고 C
  assert.equal(g.view('B').options, null);
});

// ---------- 무작위 전체 진행 ----------

function randomAction(g, rng) {
  const id = g.r.turn;
  const o = g.view(id).options;
  const pick = [];
  if (o.hit) pick.push({ type: 'hit' }, { type: 'hit' });
  if (o.stay) pick.push({ type: 'stay' });
  if (o.check) pick.push({ type: 'check' }, { type: 'check' });
  if (o.call) pick.push({ type: 'call' }, { type: 'call' });
  if (o.bet) pick.push({ type: 'bet', amount: 10 * (1 + Math.floor(rng() * Math.min(10, o.maxTo / 10))) });
  if (o.raise) {
    const steps = Math.max(0, Math.floor((o.maxTo - o.minRaiseTo) / 10));
    pick.push({ type: 'raise', amount: o.minRaiseTo + 10 * Math.floor(rng() * Math.min(steps + 1, 10)) });
  }
  if (o.allin && rng() < 0.05) pick.push({ type: 'allin' });
  if (o.fold && rng() < 0.3) pick.push({ type: 'fold' });
  return [id, pick[Math.floor(rng() * pick.length)]];
}

test('무작위 행동으로 300판을 진행해도 칩이 보존되고 게임이 끝난다', () => {
  const rng = mulberry(42);
  let finished = 0;
  for (let gi = 0; gi < 300; gi++) {
    const n = 2 + (gi % 5);
    const g = new Game(mkPlayers(n), { rng });
    let steps = 0;
    while (g.phase !== PHASE.GAMEOVER && steps < 200000) {
      if (g.phase === PHASE.RESULT) {
        assert.ok(g.chipsInvariantOk(), `chips after round ${g.round}`);
        g.nextRound();
        continue;
      }
      const [id, a] = randomAction(g, rng);
      g.act(id, a);
      assert.ok(g.chipsInvariantOk(), `chips at step ${steps}`);
      for (const p of g.players) assert.ok(p.chips >= 0 && p.chips % 10 === 0, 'chips are non-negative multiples of 10');
      steps++;
    }
    if (g.phase === PHASE.GAMEOVER) {
      finished++;
      assert.equal(g.player(g.winnerId).chips, g.totalChips);
      assert.equal(g.eliminationOrder.length, n - 1);
    }
  }
  assert.equal(finished, 300);
});
