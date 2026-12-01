// Token launch radar, model v4 ("dual-model expected value").
//
// The board ranks pre-token protocols by an expected value built from two
// halves that are fitted, never hand-listed:
//
//   (a) a value curve from the traded peers: log10(market cap) regressed on
//       log10(TVL) with a Huber robust fit on winsorized logs, fitted per
//       category when the category holds enough traded peers, else per
//       primary chain, else globally. A pre-token protocol's fitted value is
//       the curve's prediction at its own TVL.
//   (b) a launch-readiness score in (0, 1] from the protocol's own record:
//       how long it has run with no token, its 7-day TVL momentum, and the
//       launch rate of its category (the share of that category's protocols
//       whose token already trades, computed from this same snapshot).
//
//   expected value = fitted value x readiness, with a bootstrap interval
//   (200 resamples of the fitted group, seeded) shown per row.
//
// Validation is measured on the traded peers themselves and printed on the
// dashboard: leave-one-out error and a walk-forward split (fit on the
// older-listed half, predict the younger half). No protocol name is ever
// special-cased: the same functions score every row.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-v4-dual-ev';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;
export const BOOTSTRAP_DRAWS = 200;
export const BOOTSTRAP_SEED = 20261114;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when unknown. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A deterministic PRNG (mulberry32) so every run draws the same bootstrap. */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The q-th quantile of a sorted copy (linear interpolation). */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Clip each value into the [1%, 99%] band of the sample. */
function winsorize(values: number[]): number[] {
  const s = [...values].sort((a, b) => a - b);
  const lo = quantile(s, 0.01);
  const hi = quantile(s, 0.99);
  return values.map((v) => clamp(v, lo, hi));
}

export interface CurveFit {
  /** Group the curve was fitted on, e.g. "cat:Lending" or "global". */
  group: string;
  peers: number;
  intercept: number;
  slope: number;
  r2: number;
}

/**
 * Huber IRLS fit of y = a + b*x, on winsorized logs. Falls back to the
 * plain least-squares line when the sample is too small to iterate.
 */
export function huberFit(xs: number[], ys: number[], group: string): CurveFit {
  const n = xs.length;
  const wxs = winsorize(xs);
  const wys = winsorize(ys);
  const mean = (v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
  const mx = mean(wxs);
  const my = mean(wys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (wxs[i]! - mx) * (wys[i]! - my);
    den += (wxs[i]! - mx) * (wxs[i]! - mx);
  }
  let b = den > 0 ? num / den : 0;
  let a = my - b * mx;
  // Huber reweighting: residuals beyond 1.345 robust sigmas lose weight.
  for (let iter = 0; iter < 25; iter++) {
    const res = wxs.map((x, i) => wys[i]! - (a + b * x));
    const abs = res.map(Math.abs).sort((p, q) => p - q);
    const mad = abs[Math.floor(abs.length / 2)] ?? 0;
    const sigma = Math.max(1.4826 * mad, 1e-9);
    const k = 1.345 * sigma;
    const w = res.map((r) => (Math.abs(r) <= k ? 1 : k / Math.abs(r)));
    let sw = 0;
    let swx = 0;
    let swy = 0;
    for (let i = 0; i < n; i++) {
      sw += w[i]!;
      swx += w[i]! * wxs[i]!;
      swy += w[i]! * wys[i]!;
    }
    const wmx = swx / sw;
    const wmy = swy / sw;
    let n2 = 0;
    let d2 = 0;
    for (let i = 0; i < n; i++) {
      n2 += w[i]! * (wxs[i]! - wmx) * (wys[i]! - wmy);
      d2 += w[i]! * (wxs[i]! - wmx) * (wxs[i]! - wmx);
    }
    const nb = d2 > 0 ? n2 / d2 : b;
    const na = wmy - nb * wmx;
    const moved = Math.abs(na - a) + Math.abs(nb - b);
    a = na;
    b = nb;
    if (moved < 1e-12) break;
  }
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    ssTot += (wys[i]! - my) * (wys[i]! - my);
    const r = wys[i]! - (a + b * wxs[i]!);
    ssRes += r * r;
  }
  const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0;
  return { group, peers: n, intercept: a, slope: b, r2 };
}

/** A traded peer: it records a market cap and a positive TVL. */
export function isPeer(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function fitOn(peers: SnapshotProtocol[], group: string): CurveFit {
  const xs = peers.map((p) => Math.log10(p.tvl_usd));
  const ys = peers.map((p) => Math.log10(p.mcap_usd!));
  return huberFit(xs, ys, group);
}

export interface CurveSet {
  global: CurveFit;
  byCategory: Map<string, CurveFit>;
  byChain: Map<string, CurveFit>;
}

/** Fit the value curve globally, per category (>=8 peers) and per chain (>=8 peers). */
export function fitCurves(peers: SnapshotProtocol[]): CurveSet {
  const global = fitOn(peers, 'global');
  const byCategory = new Map<string, CurveFit>();
  const byChain = new Map<string, CurveFit>();
  const cats = new Map<string, SnapshotProtocol[]>();
  const chains = new Map<string, SnapshotProtocol[]>();
  for (const p of peers) {
    if (p.category !== null) {
      const arr = cats.get(p.category) ?? [];
      arr.push(p);
      cats.set(p.category, arr);
    }
    const chain = p.chains.length > 0 ? p.chains[0]! : 'unknown';
    const arr = chains.get(chain) ?? [];
    arr.push(p);
    chains.set(chain, arr);
  }
  for (const [cat, arr] of cats) if (arr.length >= 8) byCategory.set(cat, fitOn(arr, `cat:${cat}`));
  for (const [chain, arr] of chains) if (arr.length >= 8) byChain.set(chain, fitOn(arr, `chain:${chain}`));
  return { global, byCategory, byChain };
}

/** Pick the most specific curve that covers this protocol. */
export function curveFor(p: SnapshotProtocol, curves: CurveSet): CurveFit {
  if (p.category !== null) {
    const c = curves.byCategory.get(p.category);
    if (c !== undefined) return c;
  }
  const chain = p.chains.length > 0 ? p.chains[0]! : 'unknown';
  const ch = curves.byChain.get(chain);
  if (ch !== undefined) return ch;
  return curves.global;
}

/** The curve's fitted market cap at a TVL. */
export function fittedValue(fit: CurveFit, tvl: number): number {
  return Math.pow(10, fit.intercept + fit.slope * Math.log10(Math.max(1, tvl)));
}

// ---------------------------------------------------------------- readiness

export interface Readiness {
  score: number;
  tenure: number;
  momentum: number;
  launchRate: number;
  launchRatePeers: number;
}

/** Category launch rates: traded share per category, Laplace-smoothed toward the global rate. */
export function launchRates(snapshot: Snapshot): { byCategory: Map<string, number>; global: number } {
  const byCategory = new Map<string, number>();
  const totals = new Map<string, { traded: number; all: number }>();
  let gTraded = 0;
  let gAll = 0;
  for (const p of snapshot.protocols) {
    if (p.category === null) continue;
    const t = totals.get(p.category) ?? { traded: 0, all: 0 };
    t.all++;
    if (!isPreToken(p)) t.traded++;
    totals.set(p.category, t);
    gAll++;
    if (!isPreToken(p)) gTraded++;
  }
  const global = gAll > 0 ? gTraded / gAll : 0;
  for (const [cat, t] of totals) {
    // +4 pseudo-counts toward the global rate: small categories stay honest.
    byCategory.set(cat, (t.traded + 4 * global) / (t.all + 4));
  }
  return { byCategory, global };
}

/**
 * Launch-readiness in (0, 1]: tenure (older with no token scores higher,
 * capped at 3 years), momentum (7-day TVL growth, clamped), and the
 * category's launch rate. A protocol that is young, shrinking and in a
 * category where tokens rarely launch scores near the floor.
 */
export function readiness(
  p: SnapshotProtocol,
  age: number | null,
  rates: { byCategory: Map<string, number>; global: number },
): Readiness {
  const ageForModel = age ?? 365;
  const tenure = 0.5 + 0.5 * (Math.min(Math.max(ageForModel, 0), 1095) / 1095);
  const growth = clamp(finite(p.change_7d, 0), -60, 120);
  const momentum = clamp(0.75 + growth / 200, 0.5, 1);
  const rate = p.category !== null ? (rates.byCategory.get(p.category) ?? rates.global) : rates.global;
  const launchRate = 0.6 + 0.4 * clamp(rate, 0, 1);
  const score = clamp(tenure * momentum * launchRate, 0.15, 1);
  return { score, tenure, momentum, launchRate: rate, launchRatePeers: 0 };
}

// ---------------------------------------------------------------- validation

export interface Validation {
  looMedianAbsLogErr: number;
  looMape: number;
  looWithin2x: number;
  looN: number;
  wfMedianAbsLogErr: number;
  wfMape: number;
  wfN: number;
  globalR2: number;
  peers: number;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Median of a copy, ascending. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Leave-one-out and walk-forward error of the value curve on the traded
 * peers. LOO refits the peer's own group without it; walk-forward fits on
 * the older-listed half of peers (by listed_at) and predicts the younger
 * half. Errors are on market cap: |log10(pred/actual)| and MAPE.
 */
export function validateCurves(peers: SnapshotProtocol[], curves: CurveSet): Validation {
  const looLog: number[] = [];
  const looPct: number[] = [];
  let looWithin = 0;
  for (const p of peers) {
    const others = peers.filter((q) => q.slug !== p.slug);
    const groupPeers = others.filter((q) => {
      if (p.category !== null && curves.byCategory.has(p.category)) return q.category === p.category;
      const chain = p.chains.length > 0 ? p.chains[0]! : 'unknown';
      if (curves.byChain.has(chain)) return (q.chains.length > 0 ? q.chains[0]! : 'unknown') === chain;
      return true;
    });
    const fit = groupPeers.length >= 5 ? fitOn(groupPeers, 'loo') : fitOn(others, 'loo-global');
    const pred = fittedValue(fit, p.tvl_usd);
    const actual = p.mcap_usd!;
    looLog.push(Math.abs(Math.log10(pred / actual)));
    looPct.push(Math.abs(pred - actual) / actual);
    if (pred >= actual / 2 && pred <= actual * 2) looWithin++;
  }
  const dated = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const half = Math.floor(dated.length / 2);
  const older = dated.slice(0, half);
  const younger = dated.slice(half);
  const wfFit = fitOn(older, 'walk-forward-train');
  const wfLog: number[] = [];
  const wfPct: number[] = [];
  for (const p of younger) {
    const pred = fittedValue(wfFit, p.tvl_usd);
    const actual = p.mcap_usd!;
    wfLog.push(Math.abs(Math.log10(pred / actual)));
    wfPct.push(Math.abs(pred - actual) / actual);
  }
  return {
    looMedianAbsLogErr: round4(median(looLog)),
    looMape: round4(median(looPct)),
    looWithin2x: peers.length > 0 ? round4(looWithin / peers.length) : 0,
    looN: peers.length,
    wfMedianAbsLogErr: round4(median(wfLog)),
    wfMape: round4(median(wfPct)),
    wfN: younger.length,
    globalR2: round4(curves.global.r2),
    peers: peers.length,
  };
}

// ---------------------------------------------------------------- board

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    fitted_value_usd: number;
    readiness: number;
    tenure: number;
    momentum: number;
    category_launch_rate: number;
    curve_group: string;
    curve_peers: number;
    interval_lo_usd: number;
    interval_hi_usd: number;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  fitted_value_usd: number;
  readiness: number;
  interval_lo_usd: number;
  interval_hi_usd: number;
  curve_group: string;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  validation: Validation;
  curves: { global: CurveFit; byCategory: Record<string, CurveFit>; byChain: Record<string, CurveFit> };
  rows: RadarRow[];
  live: LiveRow[];
  movers: { slug: string; name: string; change_7d: number; tvl_usd: number }[];
  categories: string[];
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Farm capital sized by the protocol's TVL tier. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** Hold window from the protocol's age: younger protocols need a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Gas for one transaction on the protocol's main chain. */
function gasFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 'about $6 of gas';
  if (c === 'solana') return 'under $0.10 of gas';
  return 'under $1 of gas';
}

/** The category's one core farming action, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Supply $${capital} of USDC to ${name} on ${chain} as a lender and leave the deposit earning.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and keep the position in range.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC into ${chain} through ${name}, then use the bridged funds inside its app once.`;
  if (c.includes('stak') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and hold the receipt token.`;
  if (c.includes('perp') || c.includes('deriv')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('predict')) return `Fund an account with $${capital} on ${name} and take one small market position.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of stablecoins through ${name} on ${chain} and keep the position.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, different qualifying action for the same protocol. */
function secondActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Borrow $20 of USDC against the deposit on ${name}, then repay it the same week so the loan leaves a trace.`;
  if (c.includes('dex') || c.includes('yield')) return `Swap $25 through ${name} on ${chain} once, using a different pair than the liquidity position.`;
  if (c.includes('bridge')) return `Bridge $25 back through ${name} a week later so the round trip is recorded.`;
  if (c.includes('stak') || c.includes('restak')) return `Vote once in ${name}'s governance or delegate the stake if the app offers it.`;
  if (c.includes('perp') || c.includes('deriv')) return `Close the hedge on ${name} and reopen it once, so the account shows two separate trades.`;
  return `Use one more feature of ${name} on ${chain} — a swap, a vote or a second deposit — so the wallet is not a single-action account.`;
}

/**
 * A protocol's farm plan: six steps, each an action with what it costs, how
 * long it takes and the risk to watch. Derived from the protocol's own
 * record (category, chains, TVL, age), never from a hand-written list.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  return [
    { text: `Set aside a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline on paper.`, cost: 'no cost to create', time: '5 minutes' },
    { text: actionFor(p, capital, chain), cost: `$${capital} of capital plus ${gas}`, time: '15 minutes to set up' },
    { text: secondActionFor(p, chain), cost: `about $25 of funds plus ${gas}`, time: '20 minutes' },
    { text: `Repeat one qualifying action each week — a deposit, a swap, a vote or a borrow — so the wallet stays active across snapshots.`, cost: `${gas} a week`, time: '10 minutes a week' },
    { text: `Hold the main position for at least ${hold} days; withdrawing early can drop the wallet from a later snapshot.`, cost: `the $${capital} stays locked in the position`, time: `${hold} days` },
    { text: `Before any claim, open ${p.name}'s own rewards page from its official site and claim only from the link it publishes; never pay anyone to claim for you.`, cost: 'nothing to check', time: '10 minutes' },
  ];
}

function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page weekly.`;
  return s;
}

/** Bootstrap interval of the fitted value: resample the curve's group, refit, take p10/p90. */
function bootstrapInterval(
  fit: CurveFit,
  peers: SnapshotProtocol[],
  tvl: number,
  readinessScore: number,
): { lo: number; hi: number } {
  const draws: number[] = [];
  const rng = mulberry32(BOOTSTRAP_SEED + Math.round(tvl) % 997 + fit.peers);
  const xs = peers.map((p) => Math.log10(p.tvl_usd));
  const ys = peers.map((p) => Math.log10(p.mcap_usd!));
  for (let i = 0; i < BOOTSTRAP_DRAWS; i++) {
    const bx: number[] = [];
    const by: number[] = [];
    for (let j = 0; j < peers.length; j++) {
      const k = Math.floor(rng() * peers.length);
      bx.push(xs[k]!);
      by.push(ys[k]!);
    }
    const bfit = huberFit(bx, by, 'boot');
    draws.push(Math.pow(10, bfit.intercept + bfit.slope * Math.log10(Math.max(1, tvl))) * readinessScore);
  }
  draws.sort((a, b) => a - b);
  const lo = Math.max(1, Math.round(draws[Math.floor(draws.length * 0.1)] ?? draws[0]!));
  const hi = Math.max(lo, Math.round(draws[Math.floor(draws.length * 0.9)] ?? draws[draws.length - 1]!));
  return { lo, hi };
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const peers = snapshot.protocols.filter(isPeer);
  const curves = fitCurves(peers);
  const rates = launchRates(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const fit = curveFor(p, curves);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const read = readiness(p, age, rates);
    const fitted = fittedValue(fit, p.tvl_usd);
    const groupPeers = peers.filter((q) => {
      if (fit.group.startsWith('cat:')) return q.category === fit.group.slice(4);
      if (fit.group.startsWith('chain:')) return (q.chains.length > 0 ? q.chains[0]! : 'unknown') === fit.group.slice(6);
      return true;
    });
    const interval = bootstrapInterval(fit, groupPeers.length >= 5 ? groupPeers : peers, p.tvl_usd, read.score);
    const implied = Math.max(1, Math.round(fitted * read.score));
    return { p, age, read, fit, fitted, interval, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      fitted_value_usd: Math.max(1, Math.round(s.fitted)),
      readiness: round4(s.read.score),
      tenure: round4(s.read.tenure),
      momentum: round4(s.read.momentum),
      category_launch_rate: round4(s.read.launchRate),
      curve_group: s.fit.group,
      curve_peers: s.fit.peers,
      interval_lo_usd: s.interval.lo,
      interval_hi_usd: s.interval.hi,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** The live-token protocols, by market cap: the market's own values, kept apart from the ranked board. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const peers = snapshot.protocols.filter(isPeer);
  const curves = fitCurves(peers);
  const validation = validateCurves(peers, curves);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const movers = board
    .filter((r) => r.change_7d !== null)
    .sort((a, b) => b.change_7d! - a.change_7d!)
    .slice(0, 5)
    .map((r) => ({ slug: r.slug, name: r.name, change_7d: r.change_7d!, tvl_usd: r.tvl_usd }));
  const categories = [...new Set(board.map((r) => r.category).filter((c): c is string => c !== null))].sort();
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    validation,
    curves: {
      global: curves.global,
      byCategory: Object.fromEntries([...curves.byCategory.entries()].map(([k, v]) => [k, v])),
      byChain: Object.fromEntries([...curves.byChain.entries()].map(([k, v]) => [k, v])),
    },
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      fitted_value_usd: r.model.fitted_value_usd,
      readiness: r.model.readiness,
      interval_lo_usd: r.model.interval_lo_usd,
      interval_hi_usd: r.model.interval_hi_usd,
      curve_group: r.model.curve_group,
      farm_steps: r.farm_steps,
    })),
    live,
    movers,
    categories,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared value, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
