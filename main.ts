// Tidepool — a 6-hour Solana memecoin paper-trading bot for agent-fun/replay/v2.
//
// Idea, from measuring the kit's 24h dev window (128k events):
//   * The pilot momentum bot lost -9.49 SOL (win rate 7.7%, drawdown 96%) and the
//     reversion pilot lost -4.07 SOL: most fresh memecoins die, so chasing every
//     runner or fading every dip pays the 1.25% curve fee plus 105k lamports per
//     order on trades that mostly lose. The launch sniper pilot did best (-0.46
//     SOL, 352 coins, drawdown 5%): many small stakes, fast exits, creator-aware.
//   * Tidepool follows that shape but is stricter at entry and looser at exit:
//     buy only a launch whose creator barely bought in, whose creator has not
//     sold, with several distinct buyers and real SOL flowing in, and whose price
//     has already risen a little (traction, not a top); then let it run behind a
//     trailing stop instead of dumping it at the first pop, and cut it fast when
//     the tape turns. One small stake per coin, no adds: with 10 SOL and a 5-coin
//     cap the bot must cycle at least 20 coins of 0.01+ SOL round trips, so it
//     buys breadth, not concentration.
//
// All amounts are lamports (1 SOL = 1,000,000,000). Deterministic: no clock, no
// environment, no randomness — every decision comes from the batches the harness
// sends, iterated in insertion order.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const TUNE = {
  capitalSol: 10, // paper bankroll in SOL; the harness starts with exactly this
  stakeLamports: 40_000_000n, // 0.04 SOL per coin: small enough to cycle 20+ coins
  minBuyLamports: 10_000_000n, // 0.01 SOL: the guardrail's round-trip floor
  minAgeSlots: 10, // skip the create slot itself (bundled launches dump there)
  maxAgeSlots: 3600, // only fresh launches: about 24 minutes of slots
  maxOpenPositions: 5, // the harness cap; never commit past it
  minDistinctBuyers: 5, // several real buyers besides the creator
  maxCreatorBuyLamports: 500_000_000n, // creator's own buys: 0.5 SOL at most
  minNetFlowLamports: 100_000_000n, // 0.1 SOL net inflow on the tape so far
  minRealSolLamports: 200_000_000n, // 0.2 SOL of real reserves: the curve is alive
  entryRiseMinBps: 200, // price already up 2% from create: traction, not noise
  entryRiseMaxBps: 4000, // but not past +40%: never chase a top
  takeProfitBps: 3500, // +35% from the buy: bank the pop
  stopLossBps: 500, // -5% from the buy: cut the loser faster
  trailArmBps: 1000, // trailing stop arms once the coin is +10% up
  trailDropBps: 600, // then sell on a 6% pullback from its best price
  maxHoldSlots: 3600, // about 24 minutes: never babysit a flat coin
  maxSlippageBps: 500, // 5%: wide enough for a thin curve, tight enough to matter
} as const;

function validate(state: BotState): void {
  if (state.cash < TUNE.stakeLamports) throw new Error('starting cash below one stake');
  if (state.hello.caps.max_open_positions < 1) throw new Error('no open positions allowed');
}

// Price of one token in lamports, scaled by 10^12 (a raw lamports-per-token
// price is ~1e-5, so a 1e4 scale truncates to zero and no rise is ever seen).
function priceScaled(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }): bigint {
  if (curve.virtual_token_reserves === 0n) return 0n;
  return (curve.virtual_quote_reserves * 1_000_000_000_000n) / curve.virtual_token_reserves;
}

// Basis points of `now` against `base` (negative when below). Both are scaled prices.
function riseBps(now: bigint, base: bigint): bigint {
  if (base === 0n) return 0n;
  return ((now - base) * 10_000n) / base;
}

interface CoinNote {
  creator: Pubkey;
  createdSlot: number;
  createPrice: bigint;
  creatorBuyLamports: bigint;
  creatorSold: boolean;
  buyers: Set<Pubkey>;
  netFlowLamports: bigint;
  trades: number;
}

interface OpenTrade {
  buyPrice: bigint;
  buySlot: number;
  peakPrice: bigint;
}

const notes = new Map<Pubkey, CoinNote>();
const openTrades = new Map<Pubkey, OpenTrade>();
const boughtOnce = new Set<Pubkey>();

function noteFor(mint: Pubkey, creator: Pubkey, slot: number, createPrice: bigint): CoinNote {
  let note = notes.get(mint);
  if (note === undefined) {
    note = {
      creator,
      createdSlot: slot,
      createPrice,
      creatorBuyLamports: 0n,
      creatorSold: false,
      buyers: new Set(),
      netFlowLamports: 0n,
      trades: 0,
    };
    notes.set(mint, note);
  }
  return note;
}

function recordTrade(note: CoinNote, user: Pubkey, isBuy: boolean, solLamports: bigint): void {
  note.trades += 1;
  if (user === note.creator) {
    if (isBuy) note.creatorBuyLamports += solLamports;
    else note.creatorSold = true;
    return;
  }
  if (isBuy) {
    note.netFlowLamports += solLamports;
    if (note.buyers.size < 64) note.buyers.add(user);
  } else {
    note.netFlowLamports -= solLamports;
  }
}

function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy' && p.order.mint === mint) return true;
  }
  return false;
}

function qualifies(state: BotState, mint: Pubkey, note: CoinNote): boolean {
  const curve = state.curves.get(mint);
  if (curve === undefined || curve.complete) return false;
  const age = state.slot - note.createdSlot;
  if (age < TUNE.minAgeSlots || age > TUNE.maxAgeSlots) return false;
  if (boughtOnce.has(mint)) return false;
  if (state.positions.has(mint) || hasPendingBuy(state, mint)) return false;
  if (state.committedPositionCount() >= TUNE.maxOpenPositions) return false;
  if (note.creatorSold) return false;
  if (note.creatorBuyLamports > TUNE.maxCreatorBuyLamports) return false;
  if (note.buyers.size < TUNE.minDistinctBuyers) return false;
  if (note.netFlowLamports < TUNE.minNetFlowLamports) return false;
  if (curve.real_quote_reserves < TUNE.minRealSolLamports) return false;
  const now = priceScaled(curve);
  const rise = riseBps(now, note.createPrice);
  if (rise < TUNE.entryRiseMinBps || rise > TUNE.entryRiseMaxBps) return false;
  return true;
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];

  for (const event of batch.events) {
    if (event.event === 'CreateEvent') {
      const curve = state.curves.get(event.mint);
      const price = curve !== undefined ? priceScaled(curve) : 0n;
      noteFor(event.mint, event.creator, event.slot, price);
    } else if (event.event === 'TradeEvent') {
      const note = notes.get(event.mint);
      if (note !== undefined) recordTrade(note, event.user, event.is_buy, BigInt(event.sol_amount));
    }
  }

  // Exits first: every held coin is checked against its stop, target and clock.
  for (const [mint, holding] of state.positions) {
    const curve = state.curves.get(mint);
    const trade = openTrades.get(mint);
    if (curve === undefined || trade === undefined) continue;
    if (curve.complete) continue; // the harness closes completed curves itself
    const now = priceScaled(curve);
    if (now <= 0n) continue;
    if (now > trade.peakPrice) trade.peakPrice = now;
    const note = notes.get(mint);
    const creatorDumped = note !== undefined && note.creatorSold;
    const gain = riseBps(now, trade.buyPrice);
    const fromPeak = riseBps(now, trade.peakPrice);
    const agedOut = state.slot - trade.buySlot >= TUNE.maxHoldSlots;
    const hitTarget = gain >= TUNE.takeProfitBps;
    const hitStop = gain <= -TUNE.stopLossBps;
    const hitTrail = trade.peakPrice >= (trade.buyPrice * (10_000n + BigInt(TUNE.trailArmBps))) / 10_000n
      && fromPeak <= -TUNE.trailDropBps;
    if (creatorDumped || hitTarget || hitStop || hitTrail || agedOut) {
      orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: TUNE.maxSlippageBps });
      openTrades.delete(mint);
    }
  }

  // Entries: only coins that traded in this batch, cheapest checks first.
  // `added` counts this batch's buys: the harness only learns of them after the
  // reply, so committedPositionCount() alone would let one batch over-commit.
  let added = 0;
  for (const event of batch.events) {
    if (event.event !== 'TradeEvent') continue;
    const mint = event.mint;
    const note = notes.get(mint);
    if (note === undefined) continue;
    if (!qualifies(state, mint, note)) continue;
    if (state.committedPositionCount() + added >= TUNE.maxOpenPositions) break;
    const curve = state.curves.get(mint)!;
    const cap = state.maxBuyLamports(mint);
    let stake = TUNE.stakeLamports;
    if (stake > cap) stake = cap;
    const free = state.freeCashLamports() - state.txFeeLamports();
    if (stake > free) stake = free;
    if (stake < TUNE.minBuyLamports) continue;
    if (orders.length >= state.hello.caps.max_orders_per_batch) break;
    orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: TUNE.maxSlippageBps });
    boughtOnce.add(mint);
    added += 1;
    openTrades.set(mint, { buyPrice: priceScaled(curve), buySlot: state.slot, peakPrice: priceScaled(curve) });
  }

  return orders;
}

await runBot({
  onHello(state) {
    validate(state);
  },
  onBatch(state, batch) {
    return decide(state, batch);
  },
});
