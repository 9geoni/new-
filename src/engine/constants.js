// 게임 상수. 값은 docs/DESIGN.md를 따른다.

export const START_CHIPS = 500;
export const CHIP_UNIT = 10;
export const HAND_SIZE = 3;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;

// 주사위 면: 라운드 목표 숫자
export const DICE_FACES = [5, 7, 9, 10, 11, 12];

// 카드 숫자별 장수 (총 35장)
export const DECK_COMPOSITION = [
  [7, 1],
  [6, 2],
  [5, 3],
  [4, 4],
  [3, 5],
  [2, 6],
  [1, 7],
  [-1, 7],
];

// 앤티: 1~5라운드 10칩, 이후 5라운드마다 2배
export const ANTE_BASE = 10;
export const ANTE_STEP_ROUNDS = 5;

export function anteForRound(round) {
  return ANTE_BASE * 2 ** Math.floor((round - 1) / ANTE_STEP_ROUNDS);
}

// 다음 앤티 인상이 일어나는 라운드 번호
export function nextAnteRaiseRound(round) {
  return (Math.floor((round - 1) / ANTE_STEP_ROUNDS) + 1) * ANTE_STEP_ROUNDS + 1;
}

export const PHASE = Object.freeze({
  BET1: 'bet1',
  HITSTAY: 'hitstay',
  BET2: 'bet2',
  RESULT: 'result',
  GAMEOVER: 'gameover',
});
