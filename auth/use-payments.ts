import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
	cancelPaymentsCancelPost,
	downgradePaymentsDowngradePost,
	getSubscriptionPaymentsSubscriptionGet,
	listProvidersPaymentsProvidersGet,
	listTiersPaymentsTiersGet,
	regionPaymentsRegionGet,
	restartPaymentsRestartPost,
	resumePaymentsResumePost,
	subscribePaymentsSubscribePost,
	topupPacksPaymentsTopupPacksGet,
	topupPaymentsTopupPost,
	upgradePaymentsUpgradePost,
} from "../inference-sdk";
import { useAccountStore } from "./account";
import { PAYG_TIER, isPaygPlan } from "./plan";

const unwrap = <T>(response: { data?: T; error?: unknown }, fallback: string): T => {
	if (response.error) {
		const detail = (response.error as { detail?: unknown })?.detail;
		throw new Error(detail ? detail.toString() : fallback);
	}
	return response.data as T;
};

/** Providers available to the current user (fiat for everyone, the matching chain provider for wallet users). */
export function usePaymentProviders() {
	const isAuthenticated = useAccountStore((state) => state.isAuthenticated);
	return useQuery({
		queryKey: ["paymentProviders"],
		queryFn: async () => unwrap(await listProvidersPaymentsProvidersGet(), "Failed to load payment providers"),
		enabled: isAuthenticated,
	});
}

/** Whether the *session* is a wallet account, per the rails the API offers it: wallet accounts get
 * crypto providers only, email/OAuth accounts get fiat only. The locally connected browser wallet is
 * NOT the answer — an email user can have one connected, and billing routed off it hits a 400.
 * False until the providers query resolves, so gate actions on a resolved provider, not on this. */
export function useIsWalletAccount(): boolean {
	const { data } = usePaymentProviders();
	return !!data?.some((p) => p.kind === "crypto");
}

/** Chains the session can pay on, from its crypto providers. Empty for a card account and until the
 * providers query resolves — callers that offer a wallet choice should fall back to offering all. */
export function useWalletChains(): string[] {
	const { data } = usePaymentProviders();
	return (data ?? []).flatMap((p) => (p.kind === "crypto" && p.chain ? [p.chain] : []));
}

/** Subscription tiers + pricing/allowances (public). */
export function useTiers() {
	return useQuery({
		queryKey: ["paymentTiers"],
		queryFn: async () => unwrap(await listTiersPaymentsTiersGet(), "Failed to load tiers"),
		staleTime: 60 * 60 * 1000,
	});
}

/** Payment region resolved from the caller's IP (public). No fallback here — consumers should
 * default to USD display while `data` is still undefined. */
export function usePaymentRegion() {
	return useQuery({
		queryKey: ["paymentRegion"],
		queryFn: async () => unwrap(await regionPaymentsRegionGet(), "Failed to load payment region"),
		staleTime: 60 * 60 * 1000,
	});
}

/** Fixed EUR top-up packs (gross, VAT-inclusive) for card top-ups in the EUR region (public). */
export function useTopupPacks() {
	return useQuery({
		queryKey: ["topupPacks"],
		queryFn: async () => unwrap(await topupPacksPaymentsTopupPacksGet(), "Failed to load top-up packs"),
		staleTime: 60 * 60 * 1000,
	});
}

/** Current subscription state + dual-window allowance snapshot. */
export function useSubscription(options?: { refetchInterval?: number | false }) {
	const isAuthenticated = useAccountStore((state) => state.isAuthenticated);
	return useQuery({
		queryKey: ["subscription"],
		queryFn: async () => unwrap(await getSubscriptionPaymentsSubscriptionGet(), "Failed to load subscription"),
		enabled: isAuthenticated,
		...options,
	});
}

/** Plan state derived from the subscription + tier list: the effective tier, and whether a higher
 * tier exists (so the UI can show an Upgrade affordance only when it's actionable). */
export function useCanUpgrade(): {
	loading: boolean;
	tier: string;
	isFree: boolean;
	canUpgrade: boolean;
	isPayg: boolean;
} {
	const { data: subscription } = useSubscription();
	const { data: tiers } = useTiers();
	// Checked before the no-subscription => "free" coercion below, which would mask it.
	if (subscription && isPaygPlan(subscription.tier)) {
		return { loading: false, tier: PAYG_TIER, isFree: false, canUpgrade: false, isPayg: true };
	}
	if (!subscription || !tiers || tiers.length === 0) {
		return { loading: true, tier: subscription?.tier ?? "free", isFree: true, canUpgrade: false, isPayg: false };
	}
	const order = tiers.map((t) => t.name);
	const tier = subscription.has_subscription ? (subscription.tier ?? "free") : "free";
	const currentIdx = order.indexOf(tier);
	const canUpgrade = currentIdx > -1 && currentIdx < order.length - 1;
	return { loading: false, tier, isFree: tier === "free", canUpgrade, isPayg: false };
}

/** Billing actions. Checkout flows redirect the browser to the provider's hosted page. */
export function useBillingActions() {
	const queryClient = useQueryClient();

	const redirectTo = (url?: string | null) => {
		if (url) window.location.href = url;
	};

	const onError = (action: string) => (error: unknown) =>
		toast.error(`Failed to ${action}`, {
			description: error instanceof Error ? error.message : "Unknown error occurred",
		});

	// Pass our origin as redirect_base so checkout returns the user to THIS app's /payment/callback (chat vs console).
	const redirect_base = typeof window !== "undefined" ? window.location.origin : undefined;

	const topup = useMutation({
		mutationFn: async ({ provider, amount, pack_id }: { provider: string; amount?: number; pack_id?: string }) =>
			unwrap(
				await topupPaymentsTopupPost({ body: { provider, amount, pack_id, redirect_base } }),
				"Failed to start top-up",
			),
		onSuccess: (data) => redirectTo(data.checkout_url),
		onError: onError("start top-up"),
	});

	const subscribe = useMutation({
		mutationFn: async ({ provider, tier }: { provider: string; tier: string }) =>
			unwrap(await subscribePaymentsSubscribePost({ body: { provider, tier, redirect_base } }), "Failed to subscribe"),
		onSuccess: (data) => {
			if (data.checkout_url) {
				redirectTo(data.checkout_url);
			} else {
				toast.success("Subscription updated");
				void queryClient.invalidateQueries({ queryKey: ["subscription"] });
				void queryClient.invalidateQueries({ queryKey: ["credits"] });
			}
		},
		onError: onError("subscribe"),
	});

	const upgrade = useMutation({
		mutationFn: async ({ provider, tier }: { provider: string; tier: string }) =>
			unwrap(await upgradePaymentsUpgradePost({ body: { provider, tier, redirect_base } }), "Failed to upgrade"),
		onSuccess: (data) => {
			if (data.checkout_url) {
				redirectTo(data.checkout_url);
			} else {
				toast.success("Subscription updated");
				void queryClient.invalidateQueries({ queryKey: ["subscription"] });
				void queryClient.invalidateQueries({ queryKey: ["credits"] });
			}
		},
		onError: onError("upgrade"),
	});

	// A declined charge cannot be retried on a new card: the provider binds the card to the
	// subscription for life, so recovering the tier replaces the subscription entirely.
	const restart = useMutation({
		mutationFn: async ({ provider }: { provider: string }) =>
			unwrap(await restartPaymentsRestartPost({ body: { provider, redirect_base } }), "Failed to restart subscription"),
		onSuccess: (data) => redirectTo(data.checkout_url),
		onError: onError("restart the subscription"),
	});

	const cancel = useMutation({
		mutationFn: async () => unwrap(await cancelPaymentsCancelPost(), "Failed to cancel"),
		onSuccess: async (data) => {
			toast.success(data.message);
			await queryClient.invalidateQueries({ queryKey: ["subscription"] });
		},
		onError: onError("cancel subscription"),
	});

	const downgrade = useMutation({
		mutationFn: async ({ tier }: { tier: string }) =>
			unwrap(await downgradePaymentsDowngradePost({ body: { tier } }), "Failed to downgrade"),
		onSuccess: async () => {
			toast.success("Downgrade scheduled for the end of the billing period");
			await queryClient.invalidateQueries({ queryKey: ["subscription"] });
		},
		onError: onError("downgrade"),
	});

	const resume = useMutation({
		mutationFn: async () => unwrap(await resumePaymentsResumePost(), "Failed to resume"),
		onSuccess: async (data) => {
			toast.success(data.message);
			await queryClient.invalidateQueries({ queryKey: ["subscription"] });
		},
		onError: onError("resume subscription"),
	});

	return { topup, subscribe, upgrade, restart, cancel, downgrade, resume };
}
