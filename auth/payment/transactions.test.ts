import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForBaseTransaction } from "./transactions";

const { ethGetTransactionReceipt, getRpcClient } = vi.hoisted(() => ({
	ethGetTransactionReceipt: vi.fn(),
	getRpcClient: vi.fn(),
}));

vi.mock("thirdweb", () => ({
	eth_getTransactionReceipt: ethGetTransactionReceipt,
	getRpcClient,
}));

vi.mock("thirdweb/chains", () => ({ base: { id: 8453 } }));

const client = {} as Parameters<typeof waitForBaseTransaction>[0];
const hash = "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

describe("waitForBaseTransaction", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		ethGetTransactionReceipt.mockReset();
		getRpcClient.mockReset().mockReturnValue({});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("rejects immediately when the transaction reverted", async () => {
		ethGetTransactionReceipt.mockResolvedValue({ status: "reverted" });
		let outcome: unknown = "pending";
		void waitForBaseTransaction(client, hash).then(
			(receipt) => {
				outcome = receipt;
			},
			(error) => {
				outcome = error;
			},
		);

		await vi.advanceTimersByTimeAsync(0);

		expect(outcome).toBeInstanceOf(Error);
		expect((outcome as Error).message).toBe("Transaction reverted");
		expect(ethGetTransactionReceipt).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("retries while the receipt is unavailable and returns on success", async () => {
		const receipt = { status: "success" };
		ethGetTransactionReceipt.mockRejectedValueOnce(new Error("receipt not found")).mockResolvedValueOnce(receipt);

		const promise = waitForBaseTransaction(client, hash);

		await vi.advanceTimersByTimeAsync(0);
		expect(ethGetTransactionReceipt).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(3000);
		await expect(promise).resolves.toBe(receipt);
		expect(ethGetTransactionReceipt).toHaveBeenCalledTimes(2);
	});

	it("returns immediately when the transaction succeeded", async () => {
		const receipt = { status: "success" };
		ethGetTransactionReceipt.mockResolvedValue(receipt);

		await expect(waitForBaseTransaction(client, hash)).resolves.toBe(receipt);
		expect(ethGetTransactionReceipt).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
