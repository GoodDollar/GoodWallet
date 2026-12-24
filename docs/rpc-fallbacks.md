# GoodWallet EVM RPC fallback

The native wallet creates its EVM `PublicClient` and `WalletClient` instances
directly via `@goodwidget/core/viemFallbackClient` (with `viem` as a peer
dependency). One lazy public client per chain is shared by both viem call
sites and the compatibility ethers provider. Idempotent reads fail over across
the ordered endpoint list, while writes, node-local filters/subscriptions, and
nonce reads stay pinned to the primary RPC inside `viemFallbackClient`. A
chain's configured primary is attempted first; the remaining endpoints are
tried in order if a read fails. Genuine contract reverts/user rejection are
not retried as endpoint failures by viem. If all endpoints fail, the request
still fails.

## Configuration

Existing `NEXT_PUBLIC_<CHAIN>_RPC_URL` variables retain first priority.
If unset, the first curated endpoint is used. No production configuration
change is necessary to enable the curated fallbacks. To replace the
fallback list for one or more chains (without changing their primary), set
the optional build-time public environment variable:

```dotenv
NEXT_PUBLIC_EVM_RPC_FALLBACKS='{"122":["https://122.rpc.thirdweb.com","https://fuse.liquify.com"],"42220":["https://celo.drpc.org","https://42220.rpc.thirdweb.com"]}'
```

The keys are decimal EVM chain IDs. Entries are ordered HTTPS URLs; duplicates
are removed, invalid/empty lists fall back to the curated defaults, and
unrecognized chain IDs are ignored. The existing primary, if configured,
is prepended. An explicitly configured plain HTTP primary (e.g. local
development) is pinned to that URL for all reads and writes, without a
public fallback; an invalid explicit primary fails clearly. Do not put
confidential credentials in any `NEXT_PUBLIC_*`
variable; these are exposed in the browser bundle. Restrict provider keys
by origin where possible. Validate each configured endpoint against the
correct chain ID and its Multicall3 contract before release.

This uses the helper's actual viem fallback transport, but supplies an
in-memory, allowlisted catalog instead of fetching arbitrary Chainlist
endpoints at runtime. Account addresses therefore go only to configured or
vetted providers. No discovery requests, localStorage RPC secrets, or
periodic ranking probes. Each new request starts with the configured primary.

## Initial catalog (2026-12-24)

Tested from a browser-origin request context (`https://goodwallet.xyz`):
CORS preflight, `eth_chainId` (expected chain), `eth_blockNumber`,
`eth_getBalance`, and two-call Multicall3 `tryBlockAndAggregate`.
Fuse candidates also passed a 56-call aggregate and UBI's paused getter.
A second wallet-style concurrent test (six UBI getters, two Identity
getters, 56-call token/native aggregate and direct native balance, three
rounds) passed all four paths in every round at thirdweb and Liquify.
dRPC returned intermittent internal errors (including HTTP 500/code 19)
on the UBI and Identity paths, and failed the first token aggregate; it
is retained as a lower-priority tertiary candidate, not preferred.
The actual installed shared helper was also tested live across all ten
chains with a forced failing synthetic primary, then a real curated
fallback: correct chain ID, native balance and both multicall results
were returned for all ten. Fuse HTTP 500/code 19 fell through to thirdweb.

These are point-in-time results, not an uptime or rate-limit guarantee.
Thirdweb, dRPC, PublicNode and official endpoints remain subject to their
own limits. The compiled catalog is in
`src/chain/provider/EVM/rpcConfiguration.ts`.

| Chain | ID | Ordered fallback hosts |
|---|---:|---|
| Ethereum | 1 | ethereum-rpc.publicnode.com, eth.drpc.org |
| Optimism | 10 | mainnet.optimism.io, optimism-rpc.publicnode.com, optimism.drpc.org |
| XDC | 50 | xdc.public-rpc.com, rpc.xinfin.network, 50.rpc.thirdweb.com |
| BNB | 56 | 56.rpc.thirdweb.com, bsc-rpc.publicnode.com |
| Fuse | 122 | 122.rpc.thirdweb.com, fuse.liquify.com, fuse.drpc.org |
| Polygon | 137 | polygon.drpc.org, polygon-bor-rpc.publicnode.com, 137.rpc.thirdweb.com |
| Base | 8453 | mainnet.base.org, base-rpc.publicnode.com, base.drpc.org |
| Celo | 42220 | forno.celo.org, celo.drpc.org, 42220.rpc.thirdweb.com |
| Sepolia (testnet) | 11155111 | 11155111.rpc.thirdweb.com, ethereum-sepolia-rpc.publicnode.com, sepolia.drpc.org |
| Hoodi (testnet) | 560048 | rpc.hoodi.ethpandaops.io, hoodi.rpc.sentio.xyz |

Testnet chains are used only when enabled by the existing wallet settings.
The following failed a relevant test and are not included in the defaults:
`eth.merkle.io`, `rpc.xdcrpc.com`, `bsc.drpc.org`, `rpc.fuse.io`,
`ethereum-hoodi.gateway.tatum.io`. Existing explicit primary values are
still honored; operators should replace known unhealthy primaries.

## Scope and writes

- Shared fallback: native and ERC-20 balance reads, contract reads through
  the compatibility provider (identity, UBI, faucet, invite, reward),
  fee and gas estimation, transaction/receipt/history reads, widget
  and Li.Fi wallet-client reads.
- Alchemy's proprietary token catalog/balance API is still used as an
  optimization when the configured primary is an Alchemy URL. On HTTP,
  JSON-RPC, malformed response, or token-result failure it switches to the
  standard native/ERC-20 multicall path over the shared client.
- Li.Fi's own read configuration gets the same RPC lists; proprietary
  transaction history/indexer APIs remain separate.
- The installed Bridge widget takes the same ordered lists for its four public
  clients. GoodReserve 0.1.10 exposes only a single XDC RPC URL; its internal
  read client is not switched until a multi-RPC API is available.
- A signed transaction is sent only to the primary. Both latest and pending nonce reads are
  pinned to that same RPC to keep replacement decisions consistent; a transient nonce read can retry once on that node. No automatic resubmit
  to another RPC on timeout/error; the primary must support writes. The
  same applies to node-local filters/subscriptions. Normal receipt reads
  can fail over. Local account, nonce logic and approvals are unchanged.
- Non-EVM chain providers and signed transaction payloads are unchanged.
- Failed identity/UBI requests can recover in a visible wallet with an
  active account rather than remaining permanently stuck until navigation.

- Known shared-helper limitation: installed viem HTTP transport bounds the
  response-header wait, not the full response body. A server sending headers
  and stalling the body can delay failover; address this upstream in the
  core helper/viem rather than introduce a second wallet fallback transport.

- Transaction history displays execution gas costs for Base and Optimism,
  labeled as such because the available indexer and receipt fields do not
  consistently include L1 data and operator fees. Missing receipts can be
  rechecked on reopening, focus or reconnect; no background polling.
