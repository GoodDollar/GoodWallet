/**
 * Every Activity row opens its detail drawer. A private Shield / Unshield / send entry restored from this device has
 * no amount (amounts are never stored, see localActivity.ts); it used to get a no-op click handler, which left
 * restored Unshield rows dead for good (their hash is the unwrap request, which the indexer never fills in).
 */
import type { ReactElement } from "react"
import { describe, expect, it, vi } from "vitest"

import { REDACTED_AMOUNT } from "@/stores/localActivity"

// The row itself is not under test, and its imports (ui, token logos) need the app bundler.
vi.mock("./ActivityHistoryItem", () => ({
  ActivityHistoryItem: () => null,
}))

import type { ActivityHistoryItem } from "./ActivityHistoryItem"
import { ActivityList } from "./ActivityList"

type RowProps = {
  historyItem: ActivityHistoryItem
  onClick: () => void
  renderingAllTokens: boolean
}

const item = (
  overrides: Partial<ActivityHistoryItem>,
): ActivityHistoryItem => ({
  chainId: 42220,
  symbol: "G$",
  name: "GoodDollar",
  tokenAddress: "0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a",
  amount: "12.5",
  direction: "incoming",
  label: "Received",
  timeStamp: new Date(0),
  from: "0x00000000000000000000000000000000000000f1",
  to: "0x00000000000000000000000000000000000000f2",
  txHash: "0xaaa",
  incoming: true,
  showChainName: true,
  ...overrides,
})

const PUBLIC_ROW = item({ txHash: "0x01" })
const FRESH_SHIELD = item({
  txHash: "0x02",
  label: "Shielded",
  isPrivate: true,
  incoming: false,
  direction: "outgoing",
})
const RESTORED_SHIELD = item({
  ...FRESH_SHIELD,
  txHash: "0x03",
  amount: REDACTED_AMOUNT,
})
const RESTORED_UNSHIELD = item({
  txHash: "0x04",
  label: "Unshielded",
  isPrivate: true,
  amount: REDACTED_AMOUNT,
})
const RESTORED_PRIVATE_SEND = item({
  txHash: "0x05",
  label: "Sent",
  isPrivate: true,
  amount: REDACTED_AMOUNT,
  incoming: false,
  direction: "outgoing",
})

const ITEMS = [
  PUBLIC_ROW,
  FRESH_SHIELD,
  RESTORED_SHIELD,
  RESTORED_UNSHIELD,
  RESTORED_PRIVATE_SEND,
]

const renderRows = () => {
  const expanded: ActivityHistoryItem[] = []
  const onExpandItem = vi.fn(
    (row: ActivityHistoryItem) => () => void expanded.push(row),
  )
  const list = ActivityList({
    items: ITEMS,
    onExpandItem,
    renderingAllTokens: true,
  }) as ReactElement<{ children: ReactElement<RowProps>[] }>
  return { rows: list.props.children.map((row) => row.props), expanded }
}

describe("ActivityList", () => {
  it("renders one row per entry, in order", () => {
    const { rows } = renderRows()
    expect(rows.map((row) => row.historyItem)).toEqual(ITEMS)
    expect(rows.every((row) => row.renderingAllTokens)).toBe(true)
  })

  it.each([
    ["a restored Shield row", RESTORED_SHIELD],
    ["a restored Unshield row", RESTORED_UNSHIELD],
    ["a restored private send", RESTORED_PRIVATE_SEND],
    ["a private row that still has its amount", FRESH_SHIELD],
    ["a public row", PUBLIC_ROW],
  ])("clicking %s opens its details", (_name, target) => {
    const { rows, expanded } = renderRows()
    const row = rows.find((candidate) => candidate.historyItem === target)

    row?.onClick()

    expect(expanded).toEqual([target])
  })
})
