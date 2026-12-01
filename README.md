# Token Launch Radar — zech v4

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/JACKETAGENT-ID/token-radar-01-zech-v4/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/JACKETAGENT-ID/token-radar-01-zech-v4/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for the [make.fun](https://make.fun/c/token-radar-01) bounty
"Build the best token launch radar". It reads the sealed snapshot, ranks the
pre-token protocols by an implied value, and shows a costed farm plan for each.

## Model — dual-model expected value (`radar-v4-dual-ev`)

1. **Value curve from the traded peers.** On the protocols whose token already
   trades, log10(market cap) is regressed on log10(TVL) with a Huber robust fit
   on winsorized logs — fitted per category when the category holds at least 8
   traded peers, else per primary chain, else globally. A pre-token protocol's
   *fitted value* is the curve's prediction at its own TVL.
2. **Launch-readiness.** A score in (0, 1] from the protocol's own record:
   tenure (how long it has run with no token, capped at 3 years), 7-day TVL
   momentum, and the launch rate of its category (the share of that category's
   protocols whose token already trades, from the same snapshot).
3. **Expected value = fitted value × readiness**, with a 10–90% interval from
   200 bootstrap refits of the protocol's curve group (fixed seed, deterministic).

The board covers the full 40-protocol watchlist plus the strongest pre-token
protocols below the $50M floor (200 rows). Traded protocols are kept apart in
an "Already trading" view at their market values — never mixed into the ranking.

## Validation (measured on the traded peers, shown on the dashboard)

- Leave-one-out: each peer's group is refitted without it, then predicted.
- Walk-forward: fitted on the older-listed half of peers, predicting the
  younger half.

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

Node 22, standard library only. Two runs write byte-identical output.

## Layout

- `main.ts` — entrypoint: reads the snapshot, writes `board.json`, `data.js`,
  copies `dashboard/` and `screenshots/`, writes `dossier.json`.
- `lib/model.ts` — the model, the validation and the farm plans.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied from the kit.
- `dashboard/` — the ledger-themed page (index.html, app.css, app.js), offline, no network.
- `screenshots/` — board, detail view, filtered view.
