// 팟 계산: 일반적인 포커 사이드팟 방식.
//
// contributions: [{ id, amount, folded }] — 이번 라운드에 낸 칩 합계(앤티 포함)
// carry: 이전 라운드에서 이월된 칩. 가장 아래 팟(메인팟)에 더한다.
//
// 반환: [{ amount, eligible: [id...] }]  (아래 팟부터)
export function buildPots(contributions, carry = 0) {
  const live = contributions.filter((c) => !c.folded);
  if (live.length === 0) throw new Error('폴드하지 않은 참가자가 없습니다');

  const levels = [...new Set(live.map((c) => c.amount))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contributions) {
      amount += Math.max(0, Math.min(c.amount, level) - prev);
    }
    const eligible = live.filter((c) => c.amount >= level).map((c) => c.id);
    pots.push({ amount, eligible });
    prev = level;
  }

  // 폴드한 사람이 남은 사람의 최고 금액보다 많이 낸 경우(정상 흐름에서는 없음)는 맨 위 팟에 더한다.
  let leftover = 0;
  for (const c of contributions) leftover += Math.max(0, c.amount - prev);
  pots[pots.length - 1].amount += leftover;

  pots[0].amount += carry;

  // 금액이 0인 팟은 의미가 없으므로 뺀다. 단, 하나는 남긴다.
  const nonEmpty = pots.filter((p) => p.amount > 0);
  return nonEmpty.length > 0 ? nonEmpty : [pots[0]];
}

// 팟 하나의 승자를 정한다. 목표 이하 최고 합이 한 명이면 승자, 아니면 무승부(null).
export function decidePotWinner(eligible, totals, target) {
  let best = -Infinity;
  let winners = [];
  for (const id of eligible) {
    const t = totals[id];
    if (t > target) continue;
    if (t > best) {
      best = t;
      winners = [id];
    } else if (t === best) {
      winners.push(id);
    }
  }
  return winners.length === 1 ? winners[0] : null;
}
