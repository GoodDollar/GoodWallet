/**
 * Which Bubble token the "Manage private balance" (Shield / Unshield) entry points open on.
 *
 * This module has no React or app-store dependencies.
 */
import {
  type BubbleToken,
  CELO_MAINNET_CHAIN_ID,
  findBubbleToken,
  getBubbleNetwork,
} from "./config"

/** G$ is the main Bubble token: entry points without a selected Bubble token default to it. */
export const DEFAULT_MANAGE_SYMBOL = "G$"

/**
 * Bubble tokens the user can manage on `chainId` (Celo by default), with G$ first and the rest in config order.
 * Empty when the chain has no Bubble network.
 */
export const getManageableBubbleTokens = (
  chainId: number = CELO_MAINNET_CHAIN_ID,
): readonly BubbleToken[] => {
  const tokens = getBubbleNetwork(chainId)?.tokens ?? []
  const isMain = (token: BubbleToken) =>
    token.underlyingSymbol === DEFAULT_MANAGE_SYMBOL
  return [...tokens.filter(isMain), ...tokens.filter((t) => !isMain(t))]
}

/**
 * The token the manage drawer opens on: the selected wallet token when it is a Bubble token, otherwise G$ on Celo
 * (or the first manageable Bubble token if G$ is not configured).
 */
export const getDefaultManageBubbleToken = (
  selected?: { chainId: number; address: string } | undefined,
): BubbleToken | undefined =>
  findBubbleToken(selected?.chainId, selected?.address) ??
  getManageableBubbleTokens()[0]

/**
 * What tapping "Manage private balance" does: the Portfolio card, whose locked state says "Unlock to see your private
 * tokens", unlocks directly; otherwise it opens the Shield / Unshield drawer.
 */
export const manageCardAction = (
  isOnboarded: boolean,
  variant: "row" | "card",
): "unlock" | "drawer" =>
  !isOnboarded && variant === "card" ? "unlock" : "drawer"

/**
 * The tab the manage drawer opens on: Shield once unlocked, otherwise Unshield, the tab that offers "Unlock private
 * balance" (shielding alone needs no unlock, but a locked user came for their private balance).
 */
export const manageDrawerInitialMode = (
  isOnboarded: boolean,
): "shield" | "unshield" => (isOnboarded ? "shield" : "unshield")
