// TARGET 규칙 엔진. 서버, 소켓, 화면과 무관한 순수 상태 기계다.
// 규칙의 근거는 docs/DESIGN.md, 기획서에 없는 부분의 임시 처리는 docs/QUESTIONS.md에 적는다.

import {
  START_CHIPS,
  CHIP_UNIT,
  HAND_SIZE,
  MIN_PLAYERS,
  MAX_PLAYERS,
  DICE_FACES,
  PHASE,
  anteForRound,
  nextAnteRaiseRound,
} from './constants.js';
import { buildDeck, shuffle, handTotal } from './deck.js';
import { buildPots, decidePotWinner } from './pots.js';

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new GameError(code, message);
};

export class Game {
  /**
   * @param {{id: string, name: string}[]} players 좌석 순서(시계 방향)
   * @param {object} [opts]
   * @param {() => number} [opts.rng] 난수 함수
   * @param {number} [opts.startChips]
   * @param {Record<string, number>} [opts.chipsById] 테스트용: 참가자별 시작 칩
   * @param {(round: number) => number[] | null} [opts.deckFor] 테스트용: 라운드별 덱 순서(앞이 위)
   * @param {(round: number) => number | null} [opts.diceFor] 테스트용: 라운드별 목표
   * @param {number} [opts.firstDealer] 테스트용: 첫 선 좌석
   */
  constructor(players, opts = {}) {
    if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
      fail('PLAYER_COUNT', `참가 인원은 ${MIN_PLAYERS}~${MAX_PLAYERS}명이어야 합니다`);
    }
    this.rng = opts.rng ?? Math.random;
    this.deckFor = opts.deckFor ?? (() => null);
    this.diceFor = opts.diceFor ?? (() => null);
    const startChips = opts.startChips ?? START_CHIPS;
    const chipsOf = (id) => opts.chipsById?.[id] ?? startChips;
    this.totalChips = players.reduce((s, p) => s + chipsOf(p.id), 0);

    this.players = players.map((p, seat) => ({
      id: p.id,
      name: p.name,
      seat,
      chips: chipsOf(p.id),
      out: false,
      outRound: null,
    }));
    this.round = 0;
    this.dealer = opts.firstDealer ?? Math.floor(this.rng() * players.length);
    this.dealerPending = true; // 첫 라운드는 dealer를 옮기지 않는다
    this.carry = 0;
    this.phase = null;
    this.eliminationOrder = [];
    this.winnerId = null;
    this.log = [];
    this.startRound();
  }

  // ---------- 조회 ----------

  player(id) {
    const p = this.players.find((x) => x.id === id);
    if (!p) fail('NO_PLAYER', '없는 참가자입니다');
    return p;
  }

  rp(id) {
    return this.r.players[id];
  }

  get ante() {
    return anteForRound(this.round);
  }

  /** 이번 라운드 참가자 id (좌석 순서) */
  get participants() {
    return this.r.order;
  }

  liveIds() {
    return this.r.order.filter((id) => !this.rp(id).folded);
  }

  potTotal() {
    let sum = this.carry;
    for (const id of this.r.order) sum += this.rp(id).contributed;
    return sum;
  }

  /** 칩 보존 확인: 전원 칩 + 이번 라운드 낸 칩 + 이월 = 시작 총량 */
  chipsInvariantOk() {
    const onTable = this.phase === PHASE.RESULT || this.phase === PHASE.GAMEOVER ? 0 : this.potTotal() - this.carry;
    const sum = this.players.reduce((s, p) => s + p.chips, 0) + onTable + this.carry;
    return sum === this.totalChips;
  }

  // ---------- 라운드 진행 ----------

  startRound() {
    if (this.phase === PHASE.GAMEOVER) fail('GAME_OVER', '게임이 끝났습니다');
    this.round += 1;
    if (this.dealerPending) {
      this.dealerPending = false;
      if (this.players[this.dealer].out) this.dealer = this.nextSeat(this.dealer, (p) => !p.out);
    } else {
      this.dealer = this.nextSeat(this.dealer, (p) => !p.out);
    }

    const target = this.diceFor(this.round) ?? DICE_FACES[Math.floor(this.rng() * DICE_FACES.length)];
    const deck = this.deckFor(this.round) ?? shuffle(buildDeck(), this.rng);

    // 좌석 순서, 선부터 시작
    const order = [];
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[(this.dealer + i) % this.players.length];
      if (!p.out) order.push(p.id);
    }

    this.r = {
      target,
      deck: deck.slice(),
      order,
      players: {},
      bet: null,
      turn: null,
      result: null,
      actions: [],
    };

    const ante = this.ante;
    for (const id of order) {
      const p = this.player(id);
      const paid = Math.min(ante, p.chips); // P2: 부족하면 가진 칩 전부
      p.chips -= paid;
      this.r.players[id] = {
        hand: [],
        folded: false,
        stayed: false,
        allIn: p.chips === 0, // P2, P4: 칩이 0이면 올인 상태
        contributed: paid,
        committed: 0,
        revealed: false,
        lastAction: paid < ante ? (paid === 0 ? 'allin-carry' : 'ante-allin') : 'ante',
      };
    }
    this.emit({ type: 'round', round: this.round, target, ante, dealer: this.players[this.dealer].id });

    for (let k = 0; k < HAND_SIZE; k++) {
      for (const id of order) this.rp(id).hand.push(this.r.deck.shift());
    }

    this.startBetting(PHASE.BET1);
  }

  startBetting(phase) {
    this.phase = phase;
    for (const id of this.r.order) this.rp(id).committed = 0;
    const actors = this.r.order.filter((id) => this.canBet(id));
    this.r.bet = { currentBet: 0, needToAct: new Set(actors) };
    // 행동할 수 있는 사람이 1명 이하면 배팅할 의미가 없다
    if (actors.length <= 1) {
      this.r.bet.needToAct.clear();
      return this.finishBetting();
    }
    this.r.turn = actors[0];
  }

  canBet(id) {
    const s = this.rp(id);
    return !s.folded && !s.allIn;
  }

  finishBetting() {
    this.returnUncalledBet();
    this.r.turn = null;
    if (this.phase === PHASE.BET1) this.startHitStay();
    else this.showdown();
  }

  // 아무도 따라오지 않은 금액은 돌려준다 (일반 포커 규칙, QUESTIONS.md Q1)
  returnUncalledBet() {
    const ids = this.r.order;
    let top = null;
    for (const id of ids) {
      if (top === null || this.rp(id).committed > this.rp(top).committed) top = id;
    }
    if (top === null) return;
    const topAmt = this.rp(top).committed;
    let second = 0;
    for (const id of ids) if (id !== top) second = Math.max(second, this.rp(id).committed);
    const excess = topAmt - second;
    if (excess > 0) {
      const s = this.rp(top);
      s.committed -= excess;
      s.contributed -= excess;
      this.player(top).chips += excess;
      if (s.allIn && this.player(top).chips > 0) s.allIn = false;
      this.emit({ type: 'refund', id: top, amount: excess });
    }
  }

  startHitStay() {
    this.phase = PHASE.HITSTAY;
    const live = this.liveIds();
    this.r.turn = live.find((id) => !this.rp(id).stayed) ?? null;
    if (this.r.turn === null || this.r.deck.length === 0) this.startBetting(PHASE.BET2);
  }

  showdown() {
    this.phase = PHASE.RESULT;
    const totals = {};
    for (const id of this.r.order) totals[id] = handTotal(this.rp(id).hand);
    const contributions = this.r.order.map((id) => ({
      id,
      amount: this.rp(id).contributed,
      folded: this.rp(id).folded,
    }));
    const pots = buildPots(contributions, this.carry);
    let newCarry = 0;
    const potResults = pots.map((pot) => {
      const winner = decidePotWinner(pot.eligible, totals, this.r.target);
      if (winner) this.player(winner).chips += pot.amount;
      else newCarry += pot.amount;
      return { ...pot, winner };
    });
    this.carry = newCarry;
    this.r.result = { reason: 'showdown', totals, pots: potResults };
    this.emit({ type: 'result', pots: potResults });
    this.afterResult();
  }

  // P1: 한 명 빼고 모두 폴드하면 남은 사람이 즉시 전부 가져간다
  winByFold(winner) {
    this.r.turn = null;
    this.phase = PHASE.RESULT;
    const amount = this.potTotal();
    this.player(winner).chips += amount;
    this.carry = 0;
    this.r.result = {
      reason: 'allFolded',
      totals: null,
      pots: [{ amount, eligible: [winner], winner }],
    };
    this.emit({ type: 'result', reason: 'allFolded', winner, amount });
    this.afterResult();
  }

  afterResult() {
    for (const id of this.r.order) this.rp(id).committed = 0;
    for (const p of this.players) {
      // P4: 이월 팟이 남아 있으면 칩이 0이어도 탈락하지 않는다
      if (!p.out && p.chips === 0 && this.carry === 0) {
        p.out = true;
        p.outRound = this.round;
        this.eliminationOrder.push(p.id);
        this.emit({ type: 'eliminated', id: p.id });
      }
    }
    const remaining = this.players.filter((p) => !p.out);
    if (remaining.length <= 1) {
      this.phase = PHASE.GAMEOVER;
      this.winnerId = remaining[0]?.id ?? null;
      this.emit({ type: 'gameover', winner: this.winnerId });
    }
  }

  /** RESULT 단계에서 다음 라운드로 */
  nextRound() {
    if (this.phase !== PHASE.RESULT) fail('BAD_PHASE', '결과 단계가 아닙니다');
    this.startRound();
  }

  /** 연결 끊김 등으로 게임을 강제로 끝낼 때 (P7): 칩이 가장 많은 사람(동점이면 여러 명) */
  forceEnd() {
    if (this.phase === PHASE.GAMEOVER) return;
    // 진행 중인 라운드의 칩은 낸 사람에게 돌려준다
    if (this.phase !== PHASE.RESULT && this.r) {
      for (const id of this.r.order) {
        this.player(id).chips += this.rp(id).contributed;
        this.rp(id).contributed = 0;
      }
    }
    const max = Math.max(...this.players.filter((p) => !p.out).map((p) => p.chips));
    const tops = this.players.filter((p) => !p.out && p.chips === max).map((p) => p.id);
    this.phase = PHASE.GAMEOVER;
    this.winnerId = tops[0] ?? null;
    this.coWinners = tops;
    this.forced = true;
    this.emit({ type: 'gameover', winner: this.winnerId, coWinners: tops, forced: true });
  }

  // ---------- 행동 ----------

  /**
   * @param {string} id
   * @param {{type: string, amount?: number}} action
   *   bet1/bet2: check | bet{amount} | call | raise{amount: 올린 뒤 이번 배팅 총액} | allin | fold
   *   hitstay: hit | stay
   *   result: reveal (폴드한 사람의 카드 공개, P5)
   */
  act(id, action) {
    const p = this.player(id);
    const type = action?.type;
    if (type === 'reveal') return this.reveal(id);
    if (p.out) fail('OUT', '탈락한 참가자입니다');

    if (this.phase === PHASE.RESULT || this.phase === PHASE.GAMEOVER) fail('BAD_PHASE', '지금은 행동할 수 없습니다');
    if (this.r.turn !== id) fail('NOT_YOUR_TURN', '내 차례가 아닙니다');

    if (this.phase === PHASE.HITSTAY) return this.actHitStay(id, type);
    return this.actBet(id, type, action.amount);
  }

  actHitStay(id, type) {
    const s = this.rp(id);
    if (type === 'hit') {
      if (this.r.deck.length === 0) fail('DECK_EMPTY', '덱이 비었습니다');
      s.hand.push(this.r.deck.shift());
      s.lastAction = 'hit';
    } else if (type === 'stay') {
      s.stayed = true;
      s.lastAction = 'stay';
    } else {
      fail('BAD_ACTION', '지금은 HIT 또는 STAY만 할 수 있습니다');
    }
    this.r.actions.push({ id, type });
    this.emit({ type, id });

    const remaining = this.liveIds().filter((x) => !this.rp(x).stayed);
    if (remaining.length === 0 || this.r.deck.length === 0) {
      this.r.turn = null;
      return this.startBetting(PHASE.BET2);
    }
    this.r.turn = this.nextInOrder(id, (x) => remaining.includes(x));
  }

  actBet(id, type, amount) {
    const s = this.rp(id);
    const p = this.player(id);
    const bet = this.r.bet;
    const toCall = bet.currentBet - s.committed;
    let raised = false;

    const pay = (n) => {
      p.chips -= n;
      s.committed += n;
      s.contributed += n;
      if (p.chips === 0) s.allIn = true;
    };
    const checkAmount = (n) => {
      if (!Number.isInteger(n)) fail('BAD_AMOUNT', '금액이 올바르지 않습니다');
      if (n % CHIP_UNIT !== 0) fail('BAD_AMOUNT', `${CHIP_UNIT}칩 단위로만 걸 수 있습니다`);
    };

    switch (type) {
      case 'check':
        if (bet.currentBet !== 0) fail('BAD_ACTION', '누군가 걸었기 때문에 체크할 수 없습니다');
        break;
      case 'bet':
        if (bet.currentBet !== 0) fail('BAD_ACTION', '이미 배팅이 있습니다. 콜이나 레이즈를 하세요');
        checkAmount(amount);
        if (amount < CHIP_UNIT) fail('BAD_AMOUNT', `최소 ${CHIP_UNIT}칩을 걸어야 합니다`);
        if (amount > p.chips) fail('NOT_ENOUGH', '가진 칩보다 많이 걸 수 없습니다');
        pay(amount);
        bet.currentBet = s.committed;
        raised = true;
        break;
      case 'call':
        if (toCall <= 0) fail('BAD_ACTION', '콜할 금액이 없습니다');
        pay(Math.min(toCall, p.chips));
        break;
      case 'raise': {
        if (bet.currentBet === 0) fail('BAD_ACTION', '아직 배팅이 없습니다. 배팅을 하세요');
        checkAmount(amount);
        if (amount < bet.currentBet + CHIP_UNIT) {
          fail('BAD_AMOUNT', `현재 ${bet.currentBet}칩보다 ${CHIP_UNIT}칩 이상 올려야 합니다`);
        }
        const need = amount - s.committed;
        if (need > p.chips) fail('NOT_ENOUGH', '가진 칩보다 많이 걸 수 없습니다');
        pay(need);
        bet.currentBet = s.committed;
        raised = true;
        break;
      }
      case 'allin': {
        if (p.chips === 0) fail('BAD_ACTION', '걸 칩이 없습니다');
        pay(p.chips);
        if (s.committed > bet.currentBet) {
          bet.currentBet = s.committed;
          raised = true;
        }
        break;
      }
      case 'fold':
        s.folded = true;
        break;
      default:
        fail('BAD_ACTION', '지금은 배팅 단계입니다');
    }
    s.lastAction = type;
    this.r.actions.push({ id, type, amount: s.committed });
    this.emit({ type, id, committed: s.committed, currentBet: bet.currentBet });

    if (raised) {
      bet.needToAct = new Set(this.r.order.filter((x) => x !== id && this.canBet(x)));
    } else {
      bet.needToAct.delete(id);
    }

    const live = this.liveIds();
    if (live.length === 1) return this.winByFold(live[0]);

    // 남은 행동자 중 콜할 금액이 없는 사람만 남고, 행동할 수 있는 사람이 1명뿐이면 끝낸다
    if (bet.needToAct.size === 0) return this.finishBetting();
    this.r.turn = this.nextInOrder(id, (x) => bet.needToAct.has(x));
  }

  reveal(id) {
    if (this.phase !== PHASE.RESULT && this.phase !== PHASE.GAMEOVER) fail('BAD_PHASE', '결과 단계에서만 공개할 수 있습니다');
    const s = this.r.players[id];
    if (!s) fail('BAD_ACTION', '이번 라운드 참가자가 아닙니다');
    const winnerByFold = this.r.result?.reason === 'allFolded' && this.r.result.pots[0].winner === id;
    if (!s.folded && !winnerByFold) fail('BAD_ACTION', '이미 공개된 카드입니다');
    s.revealed = true;
    this.emit({ type: 'reveal', id });
  }

  /** P6: 연결이 끊긴 사람의 자동 행동. 체크할 수 있으면 체크, 아니면 폴드. HIT/STAY는 STAY. */
  autoAct(id) {
    if (this.r?.turn !== id) return false;
    if (this.phase === PHASE.HITSTAY) this.act(id, { type: 'stay' });
    else if (this.r.bet.currentBet === 0) this.act(id, { type: 'check' });
    else this.act(id, { type: 'fold' });
    return true;
  }

  // ---------- 좌석 이동 ----------

  nextSeat(seat, pred) {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const s = (seat + i) % n;
      if (pred(this.players[s])) return s;
    }
    return seat;
  }

  nextInOrder(fromId, pred) {
    const order = this.r.order;
    const i = order.indexOf(fromId);
    for (let k = 1; k <= order.length; k++) {
      const id = order[(i + k) % order.length];
      if (pred(id)) return id;
    }
    return null;
  }

  emit(event) {
    this.log.push({ ...event, round: this.round });
    if (this.log.length > 500) this.log.shift();
  }

  // ---------- 사용자별 화면 데이터 ----------

  /** viewerId에게 보여줄 상태. 공개 전 상대 카드 값, 합계, 덱 순서는 넣지 않는다. */
  view(viewerId) {
    const r = this.r;
    const showdown = this.phase === PHASE.RESULT || this.phase === PHASE.GAMEOVER;
    const reason = r.result?.reason;

    const seats = this.players.map((p) => {
      const s = r.players[p.id];
      const base = {
        id: p.id,
        name: p.name,
        seat: p.seat,
        chips: p.chips,
        out: p.out,
        inRound: !!s,
      };
      if (!s) return base;
      const isMe = p.id === viewerId;
      let visible = isMe;
      if (showdown) {
        if (reason === 'showdown') visible = visible || !s.folded || s.revealed;
        else visible = visible || s.revealed;
      }
      return {
        ...base,
        cardCount: s.hand.length,
        hand: visible ? s.hand.slice() : null,
        total: visible ? handTotal(s.hand) : null,
        folded: s.folded,
        stayed: s.stayed,
        allIn: s.allIn,
        committed: s.committed,
        contributed: s.contributed,
        revealed: s.revealed,
        lastAction: s.lastAction,
      };
    });

    const me = r.players[viewerId];
    const meP = this.players.find((p) => p.id === viewerId);
    let options = null;
    if (me && meP && !meP.out && r.turn === viewerId) {
      if (this.phase === PHASE.HITSTAY) {
        options = { hit: r.deck.length > 0, stay: true };
      } else if (this.phase === PHASE.BET1 || this.phase === PHASE.BET2) {
        const cb = r.bet.currentBet;
        const toCall = cb - me.committed;
        options = {
          check: cb === 0,
          bet: cb === 0 && meP.chips >= CHIP_UNIT,
          call: toCall > 0,
          callAmount: Math.min(toCall, meP.chips),
          raise: cb > 0 && meP.chips + me.committed >= cb + CHIP_UNIT,
          minBet: CHIP_UNIT,
          minRaiseTo: cb + CHIP_UNIT,
          maxTo: meP.chips + me.committed,
          allin: meP.chips > 0,
          fold: true,
        };
      }
    }
    if (me && showdown && (me.folded || (reason === 'allFolded' && r.result.pots[0].winner === viewerId)) && !me.revealed) {
      options = { ...(options ?? {}), reveal: true };
    }

    return {
      phase: this.phase,
      round: this.round,
      target: r.target,
      ante: this.ante,
      nextAnteRaise: nextAnteRaiseRound(this.round),
      nextAnte: anteForRound(nextAnteRaiseRound(this.round)),
      dealer: this.players[this.dealer].id,
      turn: r.turn,
      deckCount: r.deck.length,
      pot: showdown ? 0 : this.potTotal(),
      carry: this.carry,
      currentBet: r.bet?.currentBet ?? 0,
      seats,
      options,
      result: showdown && r.result ? this.publicResult(viewerId) : null,
      eliminationOrder: this.eliminationOrder.slice(),
      winner: this.winnerId,
      coWinners: this.coWinners ?? null,
      forced: !!this.forced,
    };
  }

  publicResult() {
    const r = this.r;
    const res = r.result;
    if (res.reason === 'allFolded') return { reason: res.reason, pots: res.pots, totals: null };
    const totals = {};
    for (const id of r.order) {
      const s = this.rp(id);
      if (!s.folded || s.revealed) totals[id] = res.totals[id];
    }
    return { reason: res.reason, pots: res.pots, totals };
  }
}

export { PHASE };
