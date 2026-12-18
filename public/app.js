// TARGET 클라이언트. 서버가 보낸 상태를 그리고, 사용자 선택만 서버로 보낸다.

const socket = window.io({ transports: ['websocket', 'polling'] });
const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

const SESSION_KEY = 'target.session';
const NAME_KEY = 'target.name';

let state = null; // 서버가 보낸 방 상태
let modal = null; // 'help' | null
let betAmount = null; // 배팅 입력값 유지
let betKey = null; // 입력값을 초기화할 시점 판단용
let resultKey = null;
let resultStart = 0;
let pending = false;
let replaced = false; // 같은 자리로 다른 창이 접속함
let prevState = null; // 연출용: 직전 상태와 비교한다
let fx = {}; // 이번 그리기에서 재생할 연출
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- 도우미 ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let toastTimer;
function toast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = ''), 2600);
}

function saveSession(code, token) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ code, token }));
}
function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

async function request(ev, msg = {}) {
  if (pending && ev === 'game:act') return { ok: false };
  pending = ev === 'game:act';
  try {
    const res = await socket.timeout(8000).emitWithAck(ev, msg);
    if (!res.ok && res.error) toast(res.error.message, true);
    return res;
  } catch {
    toast('서버 응답이 없습니다. 연결을 확인하세요', true);
    return { ok: false };
  } finally {
    if (ev === 'game:act') pending = false;
  }
}

const act = (type, amount) => request('game:act', { type, amount, seq: state.seq });

const ACTION_LABEL = {
  ante: '앤티',
  'ante-allin': '앤티 올인',
  'allin-carry': '이월 대기',
  check: '체크',
  bet: '배팅',
  call: '콜',
  raise: '레이즈',
  allin: '올인',
  fold: '폴드',
  hit: 'HIT',
  stay: 'STAY',
};
const PHASE_LABEL = {
  bet1: '배팅 1',
  hitstay: 'HIT / STAY',
  bet2: '배팅 2',
  result: '결과',
  gameover: '게임 종료',
};

const isBetPhase = (g) => g.phase === 'bet1' || g.phase === 'bet2';
const nameOf = (id) => state?.members.find((m) => m.id === id)?.name ?? '?';
const round10 = (n) => Math.round(n / 10) * 10;
const fmt = (n) => n.toLocaleString('ko-KR');

// ---------- 소켓 ----------

socket.on('connect', async () => {
  const s = loadSession();
  if (s?.token) {
    const res = await socket.timeout(8000).emitWithAck('room:resume', s).catch(() => null);
    if (!res?.ok) {
      clearSession();
      state = null;
      render();
    }
  } else {
    render();
  }
});

socket.on('disconnect', () => {
  if (state && !replaced) toast('연결이 끊겼습니다. 다시 연결하는 중…', true);
});

socket.on('replaced', () => {
  state = null;
  replaced = true;
  socket.disconnect();
  render();
});

socket.on('state', (st) => {
  fx = computeFx(prevState, st);
  prevState = st;
  state = st;
  render();
});

// ---------- 화면: 시작 ----------

function renderHome() {
  const params = new URLSearchParams(location.search);
  const name = h('input', {
    class: 'input',
    id: 'name',
    maxlength: 12,
    placeholder: '닉네임 (1~12자)',
    value: localStorage.getItem(NAME_KEY) ?? '',
    autocomplete: 'nickname',
  });
  const code = h('input', {
    class: 'input code-input',
    id: 'code',
    maxlength: 6,
    placeholder: '방 코드',
    value: params.get('code') ?? '',
    autocomplete: 'off',
    autocapitalize: 'characters',
  });

  const getName = () => {
    const n = name.value.trim();
    if (!n) {
      toast('닉네임을 입력하세요', true);
      name.focus();
      return null;
    }
    localStorage.setItem(NAME_KEY, n);
    return n;
  };
  const enter = async (ev, payload) => {
    const res = await request(ev, payload);
    if (res.ok) {
      saveSession(res.code, res.token);
      history.replaceState(null, '', location.pathname);
    }
  };
  const create = () => {
    const n = getName();
    if (n) enter('room:create', { name: n });
  };
  const join = () => {
    const n = getName();
    if (!n) return;
    const c = code.value.trim().toUpperCase();
    if (c.length !== 6) {
      toast('6자리 방 코드를 입력하세요', true);
      code.focus();
      return;
    }
    enter('room:join', { name: n, code: c });
  };
  code.addEventListener('keydown', (e) => e.key === 'Enter' && join());
  name.addEventListener('keydown', (e) => e.key === 'Enter' && (code.value ? join() : create()));

  return h(
    'div',
    { class: 'screen' },
    h(
      'div',
      { class: 'panel' },
      h('h1', { class: 'logo' }, 'TARGET'),
      h('p', { class: 'tagline' }, '목표 숫자를 넘지 말고, 가장 가깝게. 칩을 걸고 마지막까지 살아남으세요.'),
      h('div', { class: 'field' }, h('label', { for: 'name' }, '닉네임'), name),
      h('button', { class: 'btn btn-gold', style: 'width:100%', onclick: create }, '방 만들기'),
      h('div', { class: 'divider' }, '또는 코드로 참가'),
      h('div', { class: 'row' }, code, h('button', { class: 'btn btn-slate', onclick: join, style: 'flex:0 0 96px' }, '참가')),
      h('button', { class: 'link', onclick: () => openModal('help') }, '게임 방법 보기'),
    ),
  );
}

// ---------- 화면: 대기실 ----------

function renderLobby() {
  const me = state.members.find((m) => m.id === state.me);
  const isHost = state.hostId === state.me;
  const active = state.members.filter((m) => !m.left);
  const canStart = active.length >= state.minPlayers;
  const link = `${location.origin}/?code=${state.code}`;

  const copy = async (text, msg) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(msg);
    } catch {
      toast(text);
    }
  };

  return h(
    'div',
    { class: 'screen' },
    h(
      'div',
      { class: 'panel' },
      h('h1', { class: 'logo', style: 'font-size:30px' }, 'TARGET'),
      h('p', { class: 'tagline' }, `대기실 · ${active.length}/${state.maxPlayers}명`),
      h(
        'div',
        { class: 'room-code' },
        h('div', {}, h('div', { style: 'font-size:12px;color:var(--muted)' }, '방 코드'), h('strong', {}, state.code)),
        h(
          'div',
          { style: 'display:flex;flex-direction:column;gap:6px' },
          h('button', { class: 'btn btn-small btn-ghost', onclick: () => copy(state.code, '코드를 복사했습니다') }, '코드 복사'),
          h('button', { class: 'btn btn-small btn-ghost', onclick: () => copy(link, '초대 링크를 복사했습니다') }, '링크 복사'),
        ),
      ),
      h(
        'ul',
        { class: 'members' },
        active.map((m) =>
          h(
            'li',
            { class: 'member' },
            h('span', { class: 'dot' + (m.connected ? '' : ' off'), title: m.connected ? '연결됨' : '연결 끊김' }),
            h('span', { class: 'name' }, m.name, m.id === state.me ? ' (나)' : ''),
            m.id === state.hostId ? h('span', { class: 'badge gold' }, '방장') : null,
            h('span', { class: 'badge' + (m.ready ? ' green' : '') }, m.ready ? '준비 완료' : '대기 중'),
          ),
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { class: 'btn ' + (me?.ready ? 'btn-ghost' : 'btn-green'), onclick: () => request('room:ready', { ready: !me?.ready }) },
          me?.ready ? '준비 취소' : '준비',
        ),
        isHost ? h('button', { class: 'btn btn-gold', disabled: !canStart, onclick: () => request('room:start') }, '게임 시작') : null,
      ),
      h(
        'p',
        { class: 'hint' },
        isHost
          ? canStart
            ? '준비 여부와 관계없이 시작할 수 있습니다.'
            : `${state.minPlayers}명 이상 모이면 시작할 수 있습니다.`
          : '방장이 게임을 시작할 때까지 기다리세요.',
      ),
      h('button', { class: 'link', onclick: leaveRoom }, '방 나가기'),
      h('button', { class: 'link', style: 'margin-top:0', onclick: () => openModal('help') }, '게임 방법 보기'),
    ),
  );
}

async function leaveRoom() {
  if (state?.status === 'playing' && !confirm('게임 중에 나가면 남은 라운드는 자동으로 STAY, 체크 또는 폴드로 처리됩니다. 나갈까요?')) return;
  await request('room:leave');
  clearSession();
  state = null;
  render();
}

// ---------- 화면: 게임 ----------

function seatPosition(rel, n, narrow) {
  const angle = Math.PI / 2 + (rel * 2 * Math.PI) / n;
  const rx = narrow ? 38 : 44;
  const ry = narrow ? 40 : 42;
  return { x: 50 + rx * Math.cos(angle), y: 50 + ry * Math.sin(angle) };
}

function dealClass(id, i) {
  const from = fx.newCards?.[id];
  if (from === undefined || i < from) return '';
  return ' deal';
}
function dealDelay(id, i) {
  const from = fx.newCards?.[id] ?? 0;
  return fx.newRound ? `animation-delay:${(i * (fx.seatCount ?? 1) + (fx.seatOrder?.[id] ?? 0)) * 70}ms` : `animation-delay:${(i - from) * 70}ms`;
}

function miniCards(seat) {
  if (!seat.inRound) return h('div', { class: 'mini-cards' });
  if (seat.hand) {
    return h(
      'div',
      { class: 'mini-cards' },
      seat.hand.map((v, i) =>
        h('span', { class: 'mini-card face' + (v < 0 ? ' neg' : '') + (fx.flip?.has(seat.id) ? ' flip' : dealClass(seat.id, i)), style: dealDelay(seat.id, i) }, v),
      ),
    );
  }
  return h(
    'div',
    { class: 'mini-cards' },
    Array.from({ length: seat.cardCount }, (_, i) => h('span', { class: 'mini-card back' + dealClass(seat.id, i), style: dealDelay(seat.id, i) })),
  );
}

function seatStatus(seat, g) {
  const m = state.members.find((x) => x.id === seat.id);
  if (seat.out) return h('span', { class: 'badge red' }, '탈락');
  if (m?.left) return h('span', { class: 'badge red' }, '나감');
  if (m && !m.connected) return h('span', { class: 'badge red' }, m.away ? '자리 비움' : '연결 끊김');
  if (seat.folded) return h('span', { class: 'badge' }, '폴드');
  if (seat.allIn) return h('span', { class: 'badge gold' }, '올인');
  if (g.phase === 'hitstay' && seat.stayed) return h('span', { class: 'badge green' }, 'STAY');
  return seat.lastAction ? h('span', { class: 'badge' }, ACTION_LABEL[seat.lastAction] ?? seat.lastAction) : null;
}

function renderSeat(seat, g, pos) {
  const isTurn = g.turn === seat.id;
  const cls = ['seat'];
  if (seat.id === state.me) cls.push('me');
  if (isTurn) cls.push('turn');
  if (seat.folded) cls.push('folded');
  if (seat.out) cls.push('out');
  return h(
    'div',
    { class: cls.join(' '), style: `left:${pos.x}%;top:${pos.y}%`, 'data-id': seat.id },
    h(
      'div',
      { class: 'top' },
      g.dealer === seat.id ? h('span', { class: 'dealer-chip', title: '선' }, '선') : null,
      h('span', { class: 'nm' }, seat.name),
      h('span', { class: 'chips' }, fmt(seat.chips)),
    ),
    miniCards(seat),
    h(
      'div',
      { class: 'meta' },
      seatStatus(seat, g) ?? h('span', {}),
      isBetPhase(g) && seat.inRound && seat.committed > 0 ? h('span', { class: 'bet-tag' }, fmt(seat.committed)) : null,
    ),
    isTurn ? h('span', { class: 'turn-label' }, '차례') : null,
  );
}

function renderGame() {
  const g = state.game;
  const narrow = window.innerWidth <= 760;
  const n = g.seats.length;
  const me = g.seats.find((s) => s.id === state.me);
  const mySeat = me?.seat ?? 0;
  const isMyTurn = g.turn === state.me;

  const top = h(
    'div',
    { class: 'topbar' },
    h('span', { class: 'phase' }, PHASE_LABEL[g.phase] ?? g.phase),
    h('span', { class: 'info' }, '라운드 ', h('b', {}, g.round)),
    h('span', { class: 'info' }, '앤티 ', h('b', {}, g.ante)),
    h('span', { class: 'info next' }, `${g.nextAnteRaise}라운드부터 ${g.nextAnte}`),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn btn-small btn-ghost', onclick: () => openModal('help') }, '규칙'),
    h('button', { class: 'btn btn-small btn-ghost', onclick: leaveRoom }, '나가기'),
  );

  const center = h(
    'div',
    { class: 'center' },
    h('div', { class: 'dice' + (fx.newRound ? ' rolling' : ''), id: 'dice' }, h('small', {}, 'TARGET'), h('b', {}, g.target)),
    h('div', { class: 'pot' + (fx.potUp ? ' bump' : ''), id: 'pot' }, '팟 ', h('b', {}, fmt(g.pot))),
    g.carry > 0 ? h('div', { class: 'deck-count' }, `이월 ${fmt(g.carry)}칩 포함`) : null,
    isBetPhase(g) && g.currentBet > 0 ? h('div', { class: 'deck-count' }, `현재 배팅 ${fmt(g.currentBet)}칩`) : null,
    h('div', { class: 'deck-count' }, `덱 ${g.deckCount}장`),
  );

  const table = h(
    'div',
    { class: 'table-wrap' },
    h(
      'div',
      { class: 'table' },
      h('div', { class: 'felt' }),
      center,
      g.seats.map((s) => renderSeat(s, g, seatPosition((s.seat - mySeat + n) % n, n, narrow))),
    ),
  );

  return h('div', { class: 'game' }, top, table, renderMyArea(g, me, isMyTurn));
}

function renderMyArea(g, me, isMyTurn) {
  if (!me) return h('div', { class: 'me-area' }, '관전 중');
  const total = me.total ?? 0;
  const diff = g.target - total;
  const inRound = me.inRound;

  let status;
  if (me.out) status = '탈락했습니다. 관전 중입니다.';
  else if (!inRound) status = '이번 라운드에 참여하지 않습니다.';
  else if (me.folded) status = '이번 라운드는 폴드했습니다.';
  else if (isMyTurn) status = g.phase === 'hitstay' ? '내 차례: 한 장 더 받을까요?' : '내 차례: 배팅하세요';
  else if (g.turn) status = `${nameOf(g.turn)}님의 차례`;
  else if (me.allIn && g.phase !== 'result') status = '올인 상태입니다.';
  else status = '';

  const left = h(
    'div',
    { class: 'my-left' },
    h(
      'div',
      { class: 'my-hand' },
      (me.hand ?? []).map((v, i) =>
        h('div', { class: 'card' + (v < 0 ? ' neg' : '') + dealClass(me.id, i), 'data-v': v, style: dealDelay(me.id, i) }, v),
      ),
    ),
    h(
      'div',
      { class: 'my-stats' },
      h('span', { class: diff < 0 ? 'over' : diff === 0 ? 'exact' : '' }, '합계 ', h('b', {}, inRound ? total : '-')),
      h('span', { class: diff < 0 ? 'over' : diff === 0 ? 'exact' : '' }, '목표까지 ', h('b', {}, inRound ? diff : '-')),
      h('span', { class: 'chips' }, '내 칩 ', h('b', {}, fmt(me.chips))),
      g.dealer === me.id ? h('span', { class: 'dealer-chip', style: 'align-self:center' }, '선') : null,
      isBetPhase(g) && me.committed > 0 ? h('span', {}, '이번 배팅 ', h('b', {}, fmt(me.committed))) : null,
    ),
    h('div', { class: 'status-line' + (isMyTurn ? ' turn' : '') }, status),
  );

  return h('div', { class: 'me-area' + (isMyTurn ? ' turn' : '') }, left, renderActions(g, me, isMyTurn));
}

function renderActions(g, me, isMyTurn) {
  const o = isMyTurn ? g.options : null;
  if (g.phase === 'hitstay' || (!o && g.phase !== 'bet1' && g.phase !== 'bet2')) {
    return h(
      'div',
      { class: 'actions' },
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn btn-green big-btn', disabled: !o?.hit, onclick: () => act('hit') }, 'HIT'),
        h('button', { class: 'btn btn-slate big-btn', disabled: !o?.stay, onclick: () => act('stay') }, 'STAY'),
      ),
    );
  }

  // 배팅 단계
  const canAmount = o && (o.bet || o.raise);
  const min = o ? (o.bet ? o.minBet : o.minRaiseTo) : 10;
  const max = o ? o.maxTo : 10;
  const key = `${g.round}:${g.phase}:${g.currentBet}:${isMyTurn}`;
  if (key !== betKey) {
    betKey = key;
    betAmount = min;
  }
  betAmount = Math.max(min, Math.min(max, betAmount ?? min));

  const input = h('input', {
    class: 'input',
    type: 'number',
    inputmode: 'numeric',
    step: 10,
    min,
    max,
    value: betAmount,
    disabled: !canAmount,
    'aria-label': o?.raise ? '레이즈 후 총액' : '배팅 금액',
  });
  input.addEventListener('change', () => {
    const v = round10(Number(input.value) || min);
    betAmount = Math.max(min, Math.min(max, v));
    input.value = betAmount;
    updateAmountButton();
  });
  const setAmount = (v) => {
    betAmount = Math.max(min, Math.min(max, round10(v)));
    input.value = betAmount;
    updateAmountButton();
  };
  const amountBtn = h('button', {
    class: 'btn btn-gold',
    disabled: !canAmount,
    onclick: () => act(o.bet ? 'bet' : 'raise', betAmount),
  });
  function updateAmountButton() {
    amountBtn.textContent = o?.raise ? `레이즈 → ${fmt(betAmount)}` : `배팅 ${fmt(betAmount)}`;
  }
  updateAmountButton();

  const callBtn = o?.check
    ? h('button', { class: 'btn btn-slate', onclick: () => act('check') }, '체크')
    : h('button', { class: 'btn btn-slate', disabled: !o?.call, onclick: () => act('call') }, o?.call ? `콜 ${fmt(o.callAmount)}` : '콜');

  return h(
    'div',
    { class: 'actions' },
    h(
      'div',
      { class: 'amount-box' },
      h('button', { class: 'btn btn-ghost step', disabled: !canAmount, onclick: () => setAmount(betAmount - 10), 'aria-label': '10칩 내리기' }, '−'),
      input,
      h('button', { class: 'btn btn-ghost step', disabled: !canAmount, onclick: () => setAmount(betAmount + 10), 'aria-label': '10칩 올리기' }, '+'),
    ),
    h(
      'div',
      { class: 'quick' },
      h('button', { class: 'btn btn-small btn-ghost', disabled: !canAmount, onclick: () => setAmount(min) }, '최소'),
      h('button', { class: 'btn btn-small btn-ghost', disabled: !canAmount, onclick: () => setAmount(me.committed + g.pot / 2) }, '팟 ½'),
      h('button', { class: 'btn btn-small btn-ghost', disabled: !canAmount, onclick: () => setAmount(me.committed + g.pot) }, '팟'),
      h('button', { class: 'btn btn-small btn-ghost', disabled: !canAmount, onclick: () => setAmount(max) }, '최대'),
    ),
    h('div', { class: 'row' }, callBtn, amountBtn),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn btn-danger', disabled: !o?.fold, onclick: () => act('fold') }, '폴드'),
      h('button', { class: 'btn btn-ghost', disabled: !o?.allin, onclick: () => act('allin') }, o?.allin ? `올인 ${fmt(me.chips)}` : '올인'),
    ),
  );
}

// ---------- 결과와 종료 ----------

function renderResult(g) {
  const res = g.result;
  if (!res) return null;
  const key = `${g.round}`;
  if (key !== resultKey) {
    resultKey = key;
    resultStart = Date.now();
  }
  const inRound = g.seats.filter((s) => s.inRound);
  const winners = new Set(res.pots.map((p) => p.winner).filter(Boolean));

  const rows = inRound.map((s) => {
    const t = res.totals?.[s.id];
    let note;
    if (s.folded) note = h('span', { class: 'badge' }, '폴드');
    else if (t !== undefined && t > g.target) note = h('span', { class: 'bust' }, '초과');
    else if (winners.has(s.id)) note = h('span', { class: 'win' }, '승리');
    const flip = fx.resultIn || fx.flip?.has(s.id);
    return h(
      'li',
      { class: winners.has(s.id) && fx.resultIn ? 'glow' : '' },
      h('span', { class: 'nm' }, s.name),
      s.hand
        ? h('span', { class: 'mini-cards' }, s.hand.map((v, i) => h('span', { class: 'mini-card face' + (v < 0 ? ' neg' : '') + (flip ? ' flip' : ''), style: flip ? `animation-delay:${i * 90}ms` : '' }, v)))
        : h('span', { class: 'badge' }, '비공개'),
      h('b', {}, t !== undefined ? t : '?'),
      note,
    );
  });

  const potLines = res.pots.map((p, i) => {
    const label = res.pots.length > 1 ? (i === 0 ? '메인팟' : `사이드팟 ${i}`) : '팟';
    return h(
      'div',
      { class: 'pot-line' },
      `${label} `,
      h('b', {}, `${fmt(p.amount)}칩`),
      ' → ',
      p.winner ? `${nameOf(p.winner)} 획득` : '무승부, 다음 라운드로 이월',
    );
  });

  const elapsed = Date.now() - resultStart;
  const remain = Math.max(0, (state.resultMs ?? 7000) - elapsed);
  const bar = h('div', { style: `animation: shrink ${remain}ms linear forwards` });

  return h(
    'div',
    { class: 'overlay' },
    h(
      'div',
      { class: 'modal' },
      h('h2', {}, res.reason === 'allFolded' ? `${nameOf(res.pots[0].winner)}님 외 모두 폴드` : `라운드 ${g.round} 결과 · 목표 ${g.target}`),
      h('ul', { class: 'result-list' }, rows),
      potLines,
      g.options?.reveal ? h('button', { class: 'btn btn-slate', style: 'width:100%;margin-top:8px', onclick: () => act('reveal') }, '내 카드 공개하기') : null,
      g.phase === 'result' ? h('div', { class: 'countdown' }, bar) : null,
    ),
  );
}

function renderGameOver(g) {
  const isHost = state.hostId === state.me;
  const order = [g.winner, ...[...g.eliminationOrder].reverse()].filter(Boolean);
  const winners = g.coWinners?.length > 1 ? g.coWinners : [g.winner];
  const ranking = g.forced
    ? [...g.seats].sort((a, b) => b.chips - a.chips).map((s) => s.id)
    : order.concat(g.seats.map((s) => s.id).filter((id) => !order.includes(id)));

  return h(
    'div',
    { class: 'overlay' },
    h(
      'div',
      { class: 'modal' },
      h('h2', { style: 'text-align:center' }, '게임 종료'),
      g.forced ? h('p', { style: 'text-align:center' }, '연결된 사람이 부족해 게임을 끝냈습니다.') : null,
      fx.gameOverIn ? confetti() : null,
      h('div', { class: 'winner-big' + (fx.gameOverIn ? ' pop' : '') }, winners.filter(Boolean).map(nameOf).join(', ') + (winners.length > 1 ? ' 공동 우승' : ' 우승')),
      h(
        'ul',
        { class: 'result-list' },
        ranking.map((id, i) => {
          const s = g.seats.find((x) => x.id === id);
          return h('li', {}, h('b', {}, `${i + 1}위`), h('span', { class: 'nm' }, s.name), h('span', {}, `${fmt(s.chips)}칩`));
        }),
      ),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        isHost ? h('button', { class: 'btn btn-gold', onclick: () => request('room:lobby') }, '대기실로 (다시 하기)') : null,
        h('button', { class: 'btn btn-ghost', onclick: leaveRoom }, '나가기'),
      ),
      !isHost ? h('p', { class: 'hint' }, '방장이 대기실로 돌아가면 다시 할 수 있습니다.') : null,
    ),
  );
}

// ---------- 게임 방법 ----------

function renderHelp() {
  return h(
    'div',
    { class: 'overlay', onclick: (e) => e.target === e.currentTarget && closeModal() },
    h(
      'div',
      { class: 'modal' },
      h('h2', {}, '게임 방법'),
      h('p', {}, '매 라운드 주사위로 목표 숫자(5, 7, 9, 10, 11, 12)가 정해집니다. 목표를 넘지 않으면서 가장 가까운 합을 만든 사람이 팟을 가져갑니다.'),
      h('h3', {}, '라운드 순서'),
      h(
        'ol',
        {},
        h('li', {}, '목표 공개, 전원 앤티 납부 (1~5라운드 10칩, 5라운드마다 2배)'),
        h('li', {}, '카드 3장 받기'),
        h('li', {}, '배팅 1: 체크, 배팅, 콜, 레이즈, 폴드, 올인 (10칩 단위)'),
        h('li', {}, 'HIT / STAY: 차례대로 한 장 더 받거나 멈추기. 횟수 제한 없음'),
        h('li', {}, '배팅 2'),
        h('li', {}, '공개와 판정'),
      ),
      h('h3', {}, '카드 (35장)'),
      h('p', {}, '7×1, 6×2, 5×3, 4×4, 3×5, 2×6, 1×7, −1×7. 목표를 넘겨도 계속 받을 수 있고, −1로 다시 내려올 수 있습니다. 공개 전에는 상대의 합계를 알 수 없습니다.'),
      h('h3', {}, '승패'),
      h(
        'ul',
        {},
        h('li', {}, '폴드하지 않은 사람 중 목표 이하 최고 합이 승리합니다.'),
        h('li', {}, '최고 합이 동점이거나 모두 초과하면 무승부, 팟은 다음 라운드로 이월됩니다.'),
        h('li', {}, '한 명 빼고 모두 폴드하면 남은 사람이 바로 팟을 가져갑니다.'),
        h('li', {}, '올인하면 자기가 건 만큼의 팟만 가져갈 수 있습니다 (사이드팟).'),
        h('li', {}, '칩이 0이 되면 탈락합니다. 마지막 한 명이 우승입니다.'),
      ),
      h('p', { style: 'color:var(--muted)' }, '칩은 게임 안에서만 쓰는 점수입니다. 현금 가치가 없습니다.'),
      h('button', { class: 'btn btn-gold', style: 'width:100%;margin-top:8px', onclick: closeModal }, '닫기'),
    ),
  );
}

function openModal(name) {
  modal = name;
  render();
}
function closeModal() {
  modal = null;
  render();
}

// ---------- 그리기 ----------

// 직전 상태와 비교해 이번에 재생할 연출을 정한다
function computeFx(prev, next) {
  const out = {};
  if (reduceMotion) return out;
  const pg = prev?.game;
  const g = next?.game;
  if (!g) return out;
  if (!pg || pg.round !== g.round) {
    out.newRound = true;
    out.newCards = {};
    out.seatOrder = {};
    const order = g.seats.filter((x) => x.inRound);
    out.seatCount = order.length;
    order.forEach((x, i) => {
      out.newCards[x.id] = 0;
      out.seatOrder[x.id] = i;
    });
    return out;
  }
  out.newCards = {};
  out.bets = [];
  for (const s of g.seats) {
    const ps = pg.seats.find((x) => x.id === s.id);
    if (!ps) continue;
    if ((s.cardCount ?? 0) > (ps.cardCount ?? 0)) out.newCards[s.id] = ps.cardCount ?? 0;
    if (s.contributed > (ps.contributed ?? 0)) out.bets.push(s.id);
    if (s.hand && !ps.hand) (out.flip ??= new Set()).add(s.id);
  }
  out.potUp = g.pot > pg.pot;
  out.resultIn = g.phase === 'result' && pg.phase !== 'result';
  out.gameOverIn = g.phase === 'gameover' && pg.phase !== 'gameover';
  return out;
}

function confetti() {
  const colors = ['#e8b64c', '#f6f0e1', '#2e9e62', '#c8372d', '#6f9be0'];
  return h(
    'div',
    { class: 'confetti', 'aria-hidden': 'true' },
    Array.from({ length: 40 }, (_, i) =>
      h('i', {
        style: `left:${(i * 37) % 100}%;background:${colors[i % colors.length]};animation-delay:${(i % 10) * 60}ms;animation-duration:${1200 + ((i * 53) % 900)}ms`,
      }),
    ),
  );
}

// 배팅한 자리에서 팟으로 칩이 날아가는 연출
function flyChips() {
  if (!fx.bets?.length) return;
  const table = app.querySelector('.table');
  const pot = app.querySelector('#pot');
  if (!table || !pot) return;
  const tb = table.getBoundingClientRect();
  const pb = pot.getBoundingClientRect();
  for (const id of fx.bets) {
    const from = id === state.me ? app.querySelector('.me-area .chips') : table.querySelector(`.seat[data-id="${id}"] .chips`);
    if (!from) continue;
    const fb = from.getBoundingClientRect();
    const chip = h('span', { class: 'chip-fly' });
    chip.style.left = `${fb.left + fb.width / 2 - tb.left}px`;
    chip.style.top = `${fb.top + fb.height / 2 - tb.top}px`;
    chip.style.setProperty('--dx', `${pb.left + pb.width / 2 - fb.left - fb.width / 2}px`);
    chip.style.setProperty('--dy', `${pb.top + pb.height / 2 - fb.top - fb.height / 2}px`);
    table.append(chip);
    chip.addEventListener('animationend', () => chip.remove());
  }
}

// 주사위가 굴러가는 동안 숫자를 바꿔 보여준다 (화면에서만, 서버 진행과 무관)
function rollDice() {
  if (!fx.newRound) return;
  const b = app.querySelector('#dice b');
  if (!b) return;
  const final = b.textContent;
  const faces = [5, 7, 9, 10, 11, 12];
  let n = 0;
  const t = setInterval(() => {
    const cur = app.querySelector('#dice b');
    if (!cur || ++n > 9) {
      clearInterval(t);
      if (cur) cur.textContent = state?.game?.target ?? final;
      return;
    }
    cur.textContent = faces[Math.floor(Math.random() * faces.length)];
  }, 70);
}

function render() {
  const active = document.activeElement;
  const refocusAmount = active?.closest?.('.amount-box') && active.tagName === 'INPUT';

  // 시작 화면은 입력 중인 값을 지키기 위해 다시 만들지 않고, 도움말 창만 붙였다 뗀다
  if (!state && app.dataset.view === 'home' && app.querySelector('#name')) {
    app.querySelectorAll('.overlay').forEach((el) => el.remove());
    if (modal === 'help') app.append(renderHelp());
    return;
  }

  const frag = [];
  if (replaced) {
    app.dataset.view = 'replaced';
    app.replaceChildren(
      h('div', { class: 'screen' }, h('div', { class: 'panel', style: 'text-align:center' },
        h('h2', {}, '다른 창에서 접속했습니다'),
        h('p', { class: 'hint' }, '이 창은 더 이상 게임에 연결되어 있지 않습니다.'),
        h('button', { class: 'btn btn-gold', style: 'margin-top:16px', onclick: () => location.reload() }, '이 창에서 다시 접속'),
      )),
    );
    return;
  }
  if (!state) frag.push(renderHome());
  else if (state.status === 'lobby') frag.push(renderLobby());
  else if (state.game) {
    frag.push(renderGame());
    if (state.game.phase === 'gameover') frag.push(renderGameOver(state.game));
    else if (state.game.phase === 'result') frag.push(renderResult(state.game));
  }
  if (modal === 'help') frag.push(renderHelp());

  app.dataset.view = state ? state.status : 'home';
  app.replaceChildren(...frag);
  if (refocusAmount) app.querySelector('.amount-box input')?.focus();
  flyChips();
  rollDice();
  fx = {};
}

window.addEventListener('resize', () => state?.game && render());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modal) closeModal();
  if (!state?.game || e.target.tagName === 'INPUT') return;
  const o = state.game.turn === state.me ? state.game.options : null;
  if (!o) return;
  if (e.key === 'h' && o.hit) act('hit');
  if (e.key === 's' && o.stay) act('stay');
  if (e.key === 'c' && (o.check || o.call)) act(o.check ? 'check' : 'call');
});

render();
