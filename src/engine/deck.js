import { DECK_COMPOSITION } from './constants.js';

export function buildDeck() {
  const deck = [];
  for (const [value, count] of DECK_COMPOSITION) {
    for (let i = 0; i < count; i++) deck.push(value);
  }
  return deck;
}

// Fisher-Yates. rng는 [0, 1) 값을 돌려주는 함수다.
export function shuffle(cards, rng = Math.random) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function handTotal(hand) {
  return hand.reduce((sum, v) => sum + v, 0);
}
