# USDT Parameters

`UsdtParametersService` polls TronGrid on a schedule and caches the current USDT TRC20 transfer energy cost (~65,000 units, dynamic) — the single source of truth calculators and market fetchers call instead of hardcoding the value.

`UsdtTransferCostHistory` lists every change in what a USDT transfer burns in TRX since December 2022, served publicly at `GET /api/usdt-parameters/transfer-cost-history`.

## Canonical documentation

- [tron-chain-parameters.md](../../../../docs/tron/tron-chain-parameters.md#usdt-parameters-service) — USDT Parameters Service section, alongside the sibling Chain Parameters Service it pairs with for transfer-cost normalization
