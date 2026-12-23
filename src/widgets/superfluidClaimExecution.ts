import { CELO_CHAIN_ID, FUSE_CHAIN_ID, XDC_CHAIN_ID } from "@/chain/chain-ids"
import { AVAILABLE_CHAINS } from "@/chain/chains"
import {
  getViemClient,
  getViemWalletClient,
} from "@/chain/provider/EVM/viemClients"
import type { EVMSigner } from "@/login/types"
import { getViemAccount } from "@/sections/Swap/adapters/viemWalletAdapter"

const CITIZEN_CLAIM_CHAIN_IDS = [
  CELO_CHAIN_ID,
  FUSE_CHAIN_ID,
  XDC_CHAIN_ID,
] as const

/**
 * Supplies the Superfluid widget with local signing clients for the chains
 * supported by its embedded citizen claim widget.
 */
export const createSuperfluidCitizenClaimExecution = async (
  signer: EVMSigner,
) => {
  const account = getViemAccount(signer)
  const clientsByChain: Record<number, object> = {}

  for (const chainId of CITIZEN_CLAIM_CHAIN_IDS) {
    if (!AVAILABLE_CHAINS.has(chainId)) continue

    const [publicClient, walletClient] = await Promise.all([
      getViemClient(chainId),
      getViemWalletClient({ account, chainId }),
    ])

    clientsByChain[chainId] = {
      publicClient,
      // Citizen SDK simulate requests carry the sender as an address string.
      // Re-attach the LocalAccount here so Viem uses eth_sendRawTransaction,
      // rather than treating the request as a JSON-RPC account and calling
      // eth_sendTransaction on the public RPC.
      walletClient: {
        ...walletClient,
        writeContract: (
          request: Parameters<typeof walletClient.writeContract>[0],
        ) => walletClient.writeContract({ ...request, account } as never),
      },
    }
  }

  return {
    mode: "custodial" as const,
    clientsByChain,
  }
}
