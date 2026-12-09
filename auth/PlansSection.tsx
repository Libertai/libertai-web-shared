import { useMemo, useState } from "react";
import { AlertCircle, Check, Zap } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import {
	useBillingActions,
	useIsWalletAccount,
	usePaymentProviders,
	usePaymentRegion,
	useSubscription,
	useTiers,
} from "./use-payments";
import { ImmediateExecutionConsent } from "./payment/ImmediateExecutionConsent";
import { useAccountStore } from "./account";
import { isPaygPlan } from "./plan";
import { formatMoney } from "../lib/utils";

// Marketing copy per paid tier (Free is the default — reached via "Cancel subscription", not a card).
// Qualitative on purpose: we don't surface raw allowance numbers. Each tier lists what it adds on
// top of the one below (Claude-style "Everything in X, plus:").
const TIER_COPY: Record<string, { tagline: string; inheritsFrom: string; features: string[] }> = {
	go: {
		tagline: "For regular, everyday use",
		inheritsFrom: "Free",
		features: ["Access to all models", "Much higher usage than Free", "Longer sessions before a cooldown"],
	},
	plus: {
		tagline: "For heavy, daily workloads",
		inheritsFrom: "Go",
		features: ["3× higher weekly limit than Go", "Comfortable for all-day work", "Great for long documents and coding"],
	},
	max: {
		tagline: "For power users and automation",
		inheritsFrom: "Plus",
		features: [
			"10× higher weekly limit than Plus",
			"Built for intensive, sustained use",
			"Ideal for automation and agents",
		],
	},
};

const CURRENCY_SYMBOL: Record<string, string> = { USD: "$", EUR: "€" };

/** Money moves (subscribe/upgrade) or entitlement shrinks (downgrade/cancel) — every one of
 * these is confirmed in a dialog before acting. Paid subscribe/upgrade goes through the dialog on
 * BOTH rails, including fiat: the withdrawal-right waiver has to be collected before the redirect
 * to the hosted checkout, not after. */
type ConfirmAction = { kind: "subscribe" | "upgrade" | "downgrade" | "cancel" | "restart"; tier?: string };

export function PlansSection({ onRequireAuth, onTopUp }: { onRequireAuth?: () => void; onTopUp?: () => void } = {}) {
	const { data: subscription } = useSubscription();
	const { data: tiers } = useTiers();
	const { data: providers } = usePaymentProviders();
	const { data: regionData } = usePaymentRegion();
	const { subscribe, upgrade, restart, downgrade, cancel, resume } = useBillingActions();

	const isAuthenticated = useAccountStore((s) => s.isAuthenticated);
	// Rails are split by the SESSION's account type, not by whatever wallet the browser has
	// connected: an email/OAuth user with a wallet connected is still a card payer, and the API
	// rejects the mismatched rail either way.
	const isWallet = useIsWalletAccount();
	// Wallet users pay in USD on-chain (credits) straight to the protocol — no fiat region, no VAT.
	// The IP-resolved currency/VAT only applies to card payers. Default to USD until region resolves.
	const region = isWallet ? { currency: "USD", vat_rate: 0 } : (regionData ?? { currency: "USD", vat_rate: 0 });
	const fiatProvider = useMemo(() => providers?.find((p) => p.kind === "fiat"), [providers]);
	// Undefined while the providers query is in flight, or when the account's rail has no enabled
	// provider. Paid actions are disabled in that state rather than posting a guessed provider id.
	const billingProvider = isWallet ? "credits" : fiatProvider?.id;
	const tierOrder = useMemo(() => {
		const map: Record<string, number> = {};
		(tiers ?? []).forEach((t, i) => (map[t.name] = i));
		return map;
	}, [tiers]);

	const currentTier = subscription?.tier ?? "free";
	const hasActivePaidSub =
		!!subscription?.has_subscription && subscription?.status === "active" && currentTier !== "free";
	// A requested downgrade/cancel is SCHEDULED: the current tier stays active until period
	// end, with the target recorded in pending_tier ("free" for a cancellation). Until then
	// it can be resumed.
	const pendingTier = subscription?.pending_tier ?? null;
	const cancelScheduled = !!subscription?.cancel_at_period_end;
	// A declined charge suspends the plan (effective tier is free) and names the tier it was
	// suspended from. The card cannot be swapped on the provider's subscription, so recovery
	// sells that tier again on a fresh one — offered only while the plan isn't also winding down.
	const pausedTier = !cancelScheduled ? (subscription?.paused_tier ?? null) : null;
	const hasScheduledChange = !!pendingTier || cancelScheduled;
	// "at period end" is meaningless without the date — show it when we have it (e.g. "on Jun 28").
	const periodEnd = subscription?.current_period_end
		? `on ${new Date(subscription.current_period_end).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
		: "at period end";

	const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
	// Withdrawal-right waiver (art. L.221-28 13° c. consom.) for paid, immediately-started plans.
	const [consented, setConsented] = useState(false);
	const [consentError, setConsentError] = useState(false);
	// A paid plan that starts at once needs the waiver; scheduled changes and cancellations do not.
	const needsConsent = confirm?.kind === "subscribe" || confirm?.kind === "upgrade" || confirm?.kind === "restart";

	const closeConfirm = () => {
		setConfirm(null);
		setConsented(false);
		setConsentError(false);
	};

	const handleTierAction = (tierName: string) => {
		// Signed-out visitors can browse plans but must sign in before any billing action.
		// The host app decides where to send them (chat → /login?redirect=/plans).
		if (!isAuthenticated) {
			onRequireAuth?.();
			return;
		}
		const target = tierOrder[tierName] ?? 0;
		const current = tierOrder[currentTier] ?? 0;
		if (tierName === "free") {
			setConfirm({ kind: "downgrade", tier: "free" });
		} else if (target > current) {
			if (hasActivePaidSub) {
				setConfirm({ kind: "upgrade", tier: tierName });
			} else {
				setConfirm({ kind: "subscribe", tier: tierName });
			}
		} else if (target < current) {
			setConfirm({ kind: "downgrade", tier: tierName });
		}
	};

	const runConfirmed = () => {
		if (!confirm) return;
		if (needsConsent && !consented) {
			setConsentError(true);
			return;
		}
		if (confirm.kind === "subscribe" && confirm.tier && billingProvider) {
			subscribe.mutate({ provider: billingProvider, tier: confirm.tier });
		} else if (confirm.kind === "upgrade" && confirm.tier && billingProvider) {
			upgrade.mutate({ provider: billingProvider, tier: confirm.tier });
		} else if (confirm.kind === "restart" && billingProvider) {
			restart.mutate({ provider: billingProvider });
		} else if (confirm.kind === "downgrade" && confirm.tier) {
			downgrade.mutate({ tier: confirm.tier });
		} else if (confirm.kind === "cancel") {
			cancel.mutate();
		}
		closeConfirm();
	};

	// Rough refund preview for fiat upgrades: days left on the current cycle x its monthly price.
	const upgradeRefundEstimate = useMemo(() => {
		const currentPrice = (tiers ?? []).find((t) => t.name === currentTier)?.price_cents ?? 0;
		const end = subscription?.current_period_end ? new Date(subscription.current_period_end).getTime() : null;
		if (!end || currentPrice <= 0) return null;
		const fraction = Math.min(Math.max((end - Date.now()) / (30 * 24 * 3600 * 1000), 0), 1);
		return (currentPrice / 100) * fraction;
	}, [tiers, currentTier, subscription?.current_period_end]);

	// Monthly price of the tier being confirmed (USD; credits balance is USD-denominated).
	const confirmTierPrice = useMemo(
		() => ((tiers ?? []).find((t) => t.name === confirm?.tier)?.price_cents ?? 0) / 100,
		[tiers, confirm?.tier],
	);

	const isEndingToFree = confirm?.kind === "cancel" || (confirm?.kind === "downgrade" && confirm.tier === "free");
	const confirmTitle =
		confirm?.kind === "subscribe" ? (
			<>
				Subscribe to <span className="capitalize">{confirm.tier}</span>?
			</>
		) : confirm?.kind === "upgrade" ? (
			<>
				Upgrade to <span className="capitalize">{confirm.tier}</span>?
			</>
		) : confirm?.kind === "restart" ? (
			<>
				Restore <span className="capitalize">{confirm.tier}</span> with a new card?
			</>
		) : isEndingToFree ? (
			<>Cancel your subscription?</>
		) : (
			<>
				Switch to <span className="capitalize">{confirm?.tier}</span>?
			</>
		);

	// Signed-in users wait for their subscription: rendering tier cards before it loads would
	// offer plans to accounts that cannot subscribe.
	if (isAuthenticated && !subscription) return null;
	if (isPaygPlan(subscription?.tier)) {
		return (
			<div className="rounded-xl border p-4 flex items-center justify-between gap-3 flex-wrap">
				<p className="text-sm text-muted-foreground">This account is billed in credits only.</p>
				{onTopUp && (
					<Button size="sm" onClick={onTopUp}>
						Top up
					</Button>
				)}
			</div>
		);
	}

	return (
		<div className="flex flex-col space-y-4">
			{isAuthenticated && !isWallet && pausedTier && (
				<div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 flex items-start gap-3 flex-wrap sm:flex-nowrap">
					<AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
					<div className="flex-1 min-w-[16rem] space-y-1">
						<p className="text-sm font-medium">
							Your last payment failed, so <span className="capitalize">{pausedTier}</span> is paused
						</p>
						<p className="text-sm text-muted-foreground">
							The card on file can't be changed on this subscription — restoring your plan starts a new one, so you'll
							enter your card details again at checkout.
						</p>
					</div>
					<Button
						className="shrink-0"
						onClick={() => setConfirm({ kind: "restart", tier: pausedTier })}
						disabled={restart.isPending || !billingProvider}
					>
						Update payment method
					</Button>
				</div>
			)}

			{/* Current-plan header is only meaningful for a signed-in user. */}
			{isAuthenticated && (
				<div className="flex items-center justify-between flex-wrap gap-3">
					<div className="flex items-center gap-3">
						<Zap className="h-5 w-5 text-primary" />
						<h2 className="text-xl font-semibold">
							Plan: <span className="capitalize text-primary-text">{currentTier}</span>
						</h2>
					</div>
					{hasActivePaidSub &&
						(hasScheduledChange ? (
							<div className="flex items-center gap-3">
								<span className="text-sm text-muted-foreground">
									{pendingTier && pendingTier !== "free" ? (
										<>
											Switches to <span className="capitalize">{pendingTier}</span> {periodEnd}
										</>
									) : (
										<>Cancels {periodEnd}</>
									)}
								</span>
								<Button variant="outline" size="sm" onClick={() => resume.mutate()} disabled={resume.isPending}>
									{pendingTier && pendingTier !== "free" ? (
										<>
											Keep <span className="capitalize">{currentTier}</span>
										</>
									) : (
										"Resume subscription"
									)}
								</Button>
							</div>
						) : (
							<Button
								variant="outline"
								size="sm"
								onClick={() => setConfirm({ kind: "cancel" })}
								disabled={cancel.isPending}
							>
								Cancel subscription
							</Button>
						))}
				</div>
			)}

			<div className="grid gap-4 md:grid-cols-3">
				{/* Free is the default plan, not a sellable card — drop to it via "Cancel subscription". */}
				{(tiers ?? [])
					.filter((tier) => tier.is_paid)
					.map((tier) => {
						const copy = TIER_COPY[tier.name];
						const isCurrent = tier.name === currentTier;
						const isScheduled = tier.name === pendingTier;
						const isUpgrade = (tierOrder[tier.name] ?? 0) > (tierOrder[currentTier] ?? 0);
						// Tier data always carries currency "USD". For card payers the region decides the
						// display currency (EUR plans use the SAME number as USD, but VAT-inclusive: the price
						// IS the gross total and Revolut breaks the VAT out within it). Wallet users are USD above.
						const symbol = CURRENCY_SYMBOL[region.currency] ?? "$";
						const label = isCurrent
							? "Current plan"
							: isScheduled
								? "Scheduled"
								: isUpgrade
									? hasActivePaidSub
										? "Upgrade"
										: "Subscribe"
									: "Downgrade";
						return (
							<div
								key={tier.name}
								className={`p-6 rounded-xl border ${isCurrent ? "border-primary" : "border-border"} bg-card/50 flex flex-col`}
							>
								<h3 className="text-lg font-semibold capitalize">{tier.name}</h3>
								<p className="text-sm text-muted-foreground mt-1">{copy?.tagline}</p>
								<p className="text-2xl font-bold mt-4">
									{symbol}
									{(tier.price_cents / 100).toFixed(0)}
									<span className="text-sm font-normal text-muted-foreground">/mo</span>
									{region.currency === "EUR" && region.vat_rate > 0 && (
										<span className="text-xs font-normal text-muted-foreground ml-1.5">incl. VAT</span>
									)}
								</p>
								<Button
									className="mt-4 w-full"
									variant={isCurrent || isScheduled ? "outline" : "default"}
									disabled={isCurrent || isScheduled || downgrade.isPending || (isAuthenticated && !billingProvider)}
									onClick={() => handleTierAction(tier.name)}
								>
									{label}
								</Button>
								{copy && (
									<div className="mt-6 border-t border-border pt-4">
										<p className="text-sm font-medium mb-3">Everything in {copy.inheritsFrom}, plus:</p>
										<ul className="space-y-2">
											{copy.features.map((feature) => (
												<li key={feature} className="flex items-start gap-2 text-sm text-muted-foreground">
													<Check className="h-4 w-4 text-primary shrink-0 mt-0.5" />
													<span>{feature}</span>
												</li>
											))}
										</ul>
									</div>
								)}
							</div>
						);
					})}
			</div>
			{isAuthenticated && !isWallet && !fiatProvider && (
				<p className="text-xs text-muted-foreground">Paid plans become available once card payments are configured.</p>
			)}

			{/* Confirmation before money moves (subscribe/upgrade) or entitlement shrinks (downgrade/cancel). */}
			<Dialog open={confirm !== null} onOpenChange={(open) => !open && closeConfirm()}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>{confirmTitle}</DialogTitle>
						<DialogDescription className="space-y-2 pt-1">
							{confirm?.kind === "subscribe" ? (
								isWallet ? (
									<span>
										${confirmTierPrice.toFixed(0)} in credits will be deducted now, and your{" "}
										<span className="capitalize">{confirm.tier}</span> plan starts immediately. It renews each month
										from your prepaid credits.
									</span>
								) : (
									<span>
										You'll be taken to the payment page to set up your{" "}
										<span className="capitalize">{confirm.tier}</span> subscription. It starts as soon as the payment
										goes through, and renews each month.
									</span>
								)
							) : confirm?.kind === "upgrade" ? (
								isWallet ? (
									<span>
										You'll be charged the prorated difference for the rest of your current billing period from your
										credits, and your plan switches immediately.
									</span>
								) : (
									<span>
										Your new plan starts now with a fresh monthly cycle, billed at full price. The unused time left on
										your <span className="capitalize">{currentTier}</span> plan
										{upgradeRefundEstimate != null && <> (≈ {formatMoney(upgradeRefundEstimate)})</>} is refunded to
										your usage credits.
									</span>
								)
							) : confirm?.kind === "restart" ? (
								<span>
									You'll be taken to the payment page to enter your card. Your{" "}
									<span className="capitalize">{confirm.tier}</span> plan restarts as soon as the payment goes through,
									with a fresh monthly cycle at {formatMoney(confirmTierPrice)}. The payment that failed is not charged
									again.
								</span>
							) : isEndingToFree ? (
								<span>
									You keep <span className="capitalize">{currentTier}</span> until {periodEnd.replace(/^on /, "")}, then
									your subscription ends and you drop to the Free plan. You can resume anytime before then.
								</span>
							) : (
								<span>
									You keep <span className="capitalize">{currentTier}</span> until {periodEnd.replace(/^on /, "")}; the
									next cycle bills at the <span className="capitalize">{confirm?.tier}</span> price. You can undo this
									until the period ends.
								</span>
							)}
						</DialogDescription>
					</DialogHeader>
					{needsConsent && (
						<ImmediateExecutionConsent
							checked={consented}
							onChange={(v) => {
								setConsented(v);
								if (v) setConsentError(false);
							}}
							showError={consentError}
						/>
					)}
					<DialogFooter>
						<Button variant="outline" onClick={closeConfirm}>
							Back
						</Button>
						<Button
							variant={
								confirm?.kind === "upgrade" || confirm?.kind === "subscribe" || confirm?.kind === "restart"
									? "default"
									: "destructive"
							}
							onClick={runConfirmed}
							disabled={
								subscribe.isPending || upgrade.isPending || restart.isPending || downgrade.isPending || cancel.isPending
							}
						>
							{confirm?.kind === "subscribe" || confirm?.kind === "upgrade" || confirm?.kind === "restart"
								? isWallet
									? confirm?.kind === "subscribe"
										? "Confirm subscription"
										: "Confirm upgrade"
									: "Continue to payment"
								: isEndingToFree
									? "Cancel subscription"
									: "Confirm switch"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
