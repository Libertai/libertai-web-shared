import { eth_getTransactionReceipt, getRpcClient, type ThirdwebClient } from "thirdweb";
import { base } from "thirdweb/chains";

/**
 * Helper function to wait for transaction confirmation
 */
export const waitForBaseTransaction = async (
	client: ThirdwebClient,
	transactionHash: `0x${string}`,
	maxAttempts = 20,
) => {
	const rpcClient = getRpcClient({ client, chain: base });
	for (let i = 0; i < maxAttempts; i++) {
		let receipt: Awaited<ReturnType<typeof eth_getTransactionReceipt>> | undefined;
		try {
			receipt = await eth_getTransactionReceipt(rpcClient, {
				hash: transactionHash,
			});
		} catch (_error) {
			// Receipt might not be available yet
			await new Promise((resolve) => setTimeout(resolve, 3000));
			continue;
		}

		if (receipt && receipt.status === "success") {
			return receipt;
		}

		if (receipt && receipt.status === "reverted") {
			throw new Error("Transaction reverted");
		}

		// Wait before next attempt
		await new Promise((resolve) => setTimeout(resolve, 3000));
	}
	throw new Error("Transaction confirmation timeout");
};
