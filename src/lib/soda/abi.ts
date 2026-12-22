import { parseAbi } from "viem"

/** The parts of the Bubble ERC-7984 confidential wrapper used by GoodWallet. */
export const CONFIDENTIAL_TOKEN_ABI = parseAbi([
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function wrap(address to, uint256 amount) returns (bytes32)",
  "function confidentialTransfer(address to, bytes32 amount, bytes data) returns (bytes32)",
  "function unwrap(address from, address to, bytes32 amount, bytes data) returns (bytes32)",
  "function claimUnwrapped(bytes32 unwrapRequestId)",
  "function underlying() view returns (address)",
  "function rate() view returns (uint256)",
  "event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)",
  "event UnwrapRequested(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 amount)",
  "event UnwrapFinalized(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 encryptedAmount, uint256 cleartextAmount)",
  "event UnwrapParked(address indexed receiver, bytes32 indexed unwrapRequestId, address indexed holder, uint256 amount)",
  "event UnwrapClaimed(address indexed receiver, bytes32 indexed unwrapRequestId, uint256 amount)",
])

/** Bubble's on-chain access list (GCACL): which accounts may have an encrypted handle re-encrypted to their key. */
export const GCACL_ABI = parseAbi([
  "function permit(uint256 handle, address account)",
  "function isPermitted(uint256 handle, address account) view returns (bool)",
])

export const ERC20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
])
