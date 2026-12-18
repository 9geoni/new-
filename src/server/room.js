// 방 하나의 상태: 대기실, 참가자, 연결 상태, 게임 진행.
// 소켓 처리와 분리해서 테스트하기 쉽게 만든다. 시간 관련 값은 config로 주입한다.

import { randomBytes, randomUUID } from 'node:crypto';
import { Game, GameError, PHASE } from '../engine/game.js';
import { MIN_PLAYERS, MAX_PLAYERS } from '../engine/constants.js';

export const DEFAULT_CONFIG = {
  graceMs: 30_000, // 연결이 끊긴 뒤 자리를 기다리는 시간 (P6)
  lonelyMs: 30_000, // 연결된 사람이 1명 이하일 때 기다리는 시간 (P7)
  resultMs: 7_000, // 결과 화면을 보여주는 시간
  idleMs: 30 * 60_000, // 아무 행동이 없으면 방을 정리하는 시간
};

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0, O, 1, I 제외

export function makeRoomCode() {
  const bytes = randomBytes(6);
  let s = '';
  for (const b of bytes) s += CODE_CHARS[b % CODE_CHARS.length];
  return s;
}

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new RoomError(code, message);
};

export function cleanName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (n.length < 1 || n.length > 12) fail('BAD_NAME', '닉네임은 1~12자로 입력하세요');
  return n;
}

export class Room {
  constructor(code, config, onChange, onDispose) {
    this.code = code;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.onChange = onChange; // 상태가 바뀌면 호출 (소켓 쪽에서 모두에게 전송)
    this.onDispose = onDispose;
    this.members = []; // { id, token, name, ready, connected, away, left, socketId, graceTimer }
    this.hostId = null;
    this.status = 'lobby'; // lobby | playing | ended
    this.game = null;
    this.seq = 0; // 행동 번호: 중복 입력과 늦게 도착한 입력을 거른다
    this.timers = new Set();
    this.resultTimer = null;
    this.lonelyTimer = null;
    this.idleTimer = null;
    this.disposed = false;
    this.touch();
  }

  // ---------- 타이머 ----------

  later(ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.disposed) fn();
    }, ms);
    t.unref?.();
    this.timers.add(t);
    return t;
  }

  cancel(t) {
    if (t) {
      clearTimeout(t);
      this.timers.delete(t);
    }
    return null;
  }

  touch() {
    this.idleTimer = this.cancel(this.idleTimer);
    this.idleTimer = this.later(this.config.idleMs, () => this.dispose('idle'));
  }

  dispose(reason) {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.onDispose?.(this, reason);
  }

  changed() {
    this.touch();
    this.onChange?.(this);
  }

  // ---------- 참가자 ----------

  member(id) {
    return this.members.find((m) => m.id === id);
  }

  memberByToken(token) {
    return this.members.find((m) => m.token === token);
  }

  activeMembers() {
    return this.members.filter((m) => !m.left);
  }

  join(name, socketId) {
    if (this.status !== 'lobby') fail('IN_PROGRESS', '이미 게임이 시작된 방입니다');
    if (this.activeMembers().length >= MAX_PLAYERS) fail('FULL', `방이 가득 찼습니다 (최대 ${MAX_PLAYERS}명)`);
    const clean = cleanName(name);
    if (this.activeMembers().some((m) => m.name === clean)) fail('NAME_TAKEN', '같은 닉네임이 이미 있습니다');
    const m = {
      id: 'p' + randomBytes(4).toString('hex'),
      token: randomUUID(),
      name: clean,
      ready: false,
      connected: true,
      away: false,
      left: false,
      socketId,
      graceTimer: null,
    };
    this.members.push(m);
    if (!this.hostId) this.hostId = m.id;
    this.changed();
    return m;
  }

  /** 재접속: 토큰으로 본인 자리를 찾는다 */
  resume(token, socketId) {
    const m = this.memberByToken(token);
    if (!m || m.left) fail('NO_SEAT', '돌아갈 자리가 없습니다');
    m.replacedSocketId = m.socketId && m.socketId !== socketId ? m.socketId : null;
    m.graceTimer = this.cancel(m.graceTimer);
    m.connected = true;
    m.away = false;
    m.socketId = socketId;
    this.checkLonely();
    this.changed();
    return m;
  }

  setReady(id, ready) {
    if (this.status !== 'lobby') fail('BAD_STATE', '대기실에서만 준비할 수 있습니다');
    this.member(id).ready = !!ready;
    this.changed();
  }

  /** 연결이 끊김: 30초 기다린 뒤 자리 비움 처리 */
  disconnect(id, socketId) {
    const m = this.member(id);
    if (!m || m.left) return;
    // 다른 창으로 다시 접속한 뒤 예전 창이 끊긴 경우는 무시한다
    if (socketId && m.socketId !== socketId) return;
    m.connected = false;
    m.socketId = null;
    m.graceTimer = this.cancel(m.graceTimer);
    m.graceTimer = this.later(this.config.graceMs, () => {
      m.graceTimer = null;
      if (m.connected) return;
      if (this.status === 'lobby') return this.leave(id);
      m.away = true;
      this.driveAuto();
      this.changed();
    });
    this.transferHostIfNeeded();
    this.checkLonely();
    this.changed();
  }

  /** 스스로 나감 */
  leave(id) {
    const m = this.member(id);
    if (!m || m.left) return;
    m.graceTimer = this.cancel(m.graceTimer);
    m.connected = false;
    m.socketId = null;
    if (this.status === 'playing' && this.game?.players.some((p) => p.id === id && !p.out)) {
      // 게임 중 퇴장: 자리는 남기고 자동 행동으로 처리 (P6)
      m.away = true;
      m.left = true;
      this.driveAuto();
    } else {
      this.members = this.members.filter((x) => x.id !== id);
    }
    this.transferHostIfNeeded();
    this.checkLonely();
    if (this.members.filter((x) => !x.left).length === 0) return this.dispose('empty');
    this.changed();
  }

  transferHostIfNeeded() {
    const host = this.member(this.hostId);
    if (host && host.connected && !host.left) return;
    const next = this.members.find((m) => m.connected && !m.left);
    if (next) this.hostId = next.id;
    else if (!host || host.left) this.hostId = this.activeMembers()[0]?.id ?? null;
  }

  // ---------- 게임 ----------

  start(byId) {
    if (byId !== this.hostId) fail('NOT_HOST', '방장만 시작할 수 있습니다');
    if (this.status !== 'lobby') fail('BAD_STATE', '이미 시작했습니다');
    const players = this.activeMembers();
    if (players.length < MIN_PLAYERS) fail('NOT_ENOUGH_PLAYERS', `${MIN_PLAYERS}명 이상 모여야 시작할 수 있습니다`);
    this.game = new Game(players.map((m) => ({ id: m.id, name: m.name })), this.config.gameOptions);
    this.status = 'playing';
    this.seq++;
    this.driveAuto();
    this.checkLonely();
    this.changed();
  }

  act(id, action, seq) {
    if (this.status !== 'playing' || !this.game) fail('BAD_STATE', '게임 중이 아닙니다');
    if (action?.type !== 'reveal' && seq !== this.seq) fail('STALE', '이미 처리된 입력입니다');
    try {
      this.game.act(id, action);
    } catch (e) {
      if (e instanceof GameError) fail(e.code, e.message);
      throw e;
    }
    if (action.type !== 'reveal') this.seq++;
    this.afterGameStep();
  }

  afterGameStep() {
    this.driveAuto();
    const g = this.game;
    if (g.phase === PHASE.RESULT && !this.resultTimer) {
      this.resultTimer = this.later(this.config.resultMs, () => {
        this.resultTimer = null;
        if (this.status !== 'playing' || this.game.phase !== PHASE.RESULT) return;
        this.game.nextRound();
        this.seq++;
        this.afterGameStep();
      });
    }
    if (g.phase === PHASE.GAMEOVER) this.finish();
    this.changed();
  }

  /** 자리를 비운 사람의 차례면 자동으로 행동한다 (P6) */
  driveAuto() {
    const g = this.game;
    if (!g) return;
    for (let guard = 0; guard < 100; guard++) {
      const turn = g.r?.turn;
      if (!turn || g.phase === PHASE.RESULT || g.phase === PHASE.GAMEOVER) return;
      const m = this.member(turn);
      if (!m || !m.away) return;
      g.autoAct(turn);
      this.seq++;
    }
  }

  finish() {
    this.status = 'ended';
    this.resultTimer = this.cancel(this.resultTimer);
    this.lonelyTimer = this.cancel(this.lonelyTimer);
  }

  /** 게임이 끝난 뒤 같은 사람들로 대기실로 돌아간다 */
  backToLobby(byId) {
    if (byId !== this.hostId) fail('NOT_HOST', '방장만 할 수 있습니다');
    if (this.status !== 'ended') fail('BAD_STATE', '게임이 끝난 뒤에 할 수 있습니다');
    this.members = this.members.filter((m) => !m.left && m.connected);
    for (const m of this.members) {
      m.ready = false;
      m.away = false;
    }
    this.transferHostIfNeeded();
    this.game = null;
    this.status = 'lobby';
    this.seq++;
    this.changed();
  }

  /** P7: 게임 중 연결된 사람이 1명 이하로 30초가 지나면 끝낸다. 0명이면 방을 정리한다. */
  checkLonely() {
    if (this.status !== 'playing') {
      this.lonelyTimer = this.cancel(this.lonelyTimer);
      return;
    }
    const alive = this.game.players.filter((p) => !p.out).map((p) => this.member(p.id));
    const connected = alive.filter((m) => m && m.connected).length;
    if (connected >= 2) {
      this.lonelyTimer = this.cancel(this.lonelyTimer);
      return;
    }
    if (this.lonelyTimer) return;
    this.lonelyTimer = this.later(this.config.lonelyMs, () => {
      this.lonelyTimer = null;
      if (this.status !== 'playing') return;
      const still = this.game.players
        .filter((p) => !p.out)
        .map((p) => this.member(p.id))
        .filter((m) => m && m.connected).length;
      if (still >= 2) return;
      if (this.members.every((m) => !m.connected)) return this.dispose('empty');
      this.game.forceEnd();
      this.finish();
      this.changed();
    });
  }

  // ---------- 전송 데이터 ----------

  viewFor(id) {
    return {
      code: this.code,
      status: this.status,
      hostId: this.hostId,
      me: id,
      seq: this.seq,
      resultMs: this.config.resultMs,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      members: this.members.map((m) => ({
        id: m.id,
        name: m.name,
        ready: m.ready,
        connected: m.connected,
        away: m.away,
        left: m.left,
      })),
      game: this.game ? this.game.view(id) : null,
    };
  }
}
