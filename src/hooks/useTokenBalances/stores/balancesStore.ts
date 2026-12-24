import { proxy, subscribe } from "valtio"
import { subscribeKey } from "valtio/utils"

import { type Balances, getBalances } from "../fetchers/balances"
import { amountsStore } from "./amountsStore"
import { pricesStore } from "./pricesStore"

type BalancesStore = {
  balances: Balances
}

export const balancesStore = proxy<BalancesStore>({
  balances: getBalances(amountsStore.amounts, pricesStore.prices),
})

// ProxyMap mutations notify before their internal entries are fully updated.
// Keep normal balance recomputation batched, but clear the derived view
// synchronously once the amounts store finishes invalidating the old wallet.
subscribe(amountsStore.amounts, () => {
  balancesStore.balances = getBalances(amountsStore.amounts, pricesStore.prices)
})
subscribeKey(
  amountsStore,
  "walletRevision",
  () => {
    balancesStore.balances = getBalances(
      amountsStore.amounts,
      pricesStore.prices,
    )
  },
  true,
)

subscribeKey(pricesStore, "prices", () => {
  balancesStore.balances = getBalances(amountsStore.amounts, pricesStore.prices)
})
