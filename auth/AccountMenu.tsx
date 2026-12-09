import { ReactNode } from "react";
import { ArrowUpCircle, LogOut, Mail, Zap } from "lucide-react";
import { useActiveAccount, useActiveWallet, useDisconnect } from "thirdweb/react";
import { useWallet as useSolanaWallet } from "@solana/wallet-adapter-react";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ProfileAvatar } from "./ProfileAvatar";
import { useAccountStore } from "./account";
import { useCanUpgrade } from "./use-payments";
import { SUPPORT_EMAIL } from "../lib/support";

type Me = {
	email?: string | null;
	display_name?: string | null;
	avatar_url?: string | null;
	address?: string | null;
} | null;

export type AccountMenuItem = {
	label: string;
	icon?: ReactNode;
	onSelect: () => void;
	destructive?: boolean;
};

export type AccountMenuProps = {
	/** ENS data for the connected wallet. Apps own the thirdweb client, so they resolve and pass it in. */
	ens?: { name?: string | null; displayName?: string | null; avatar?: string | null };
	/** App-specific items shown between the account header and Sign out (e.g. a Settings link). */
	items?: AccountMenuItem[];
	/** Navigate to the app's sign-in page when no session exists (renders a "Sign in" button). */
	onSignIn?: () => void;
	/** Called after a successful sign out (e.g. navigate home). */
	onSignedOut?: () => void;
	/** Called whenever any item / sign-in / sign-out is activated (e.g. close the mobile sidebar). */
	onAction?: () => void;
	/** Navigate to the app's plans/billing page. When provided AND the user is below the top tier,
	 *  the menu shows the effective plan under the name, a row upgrade icon, and an "Upgrade plan" item. */
	onUpgrade?: () => void;
};

function formatAddress(address: string) {
	return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

/**
 * Unified account dropdown shared across the LibertAI web apps. Render it in the sidebar footer so the
 * account UI is coherent everywhere. App-specific bits (ENS resolution, navigation, mobile-sidebar
 * close) are passed in as props; the chrome, label resolution, balance and sign-out are handled here.
 */
export function AccountMenu({
	ens,
	items = [],
	onSignIn,
	onSignedOut,
	onAction,
	onUpgrade,
}: Readonly<AccountMenuProps>) {
	const thirdwebAccount = useActiveAccount();
	const evmWallet = useActiveWallet();
	const solanaWallet = useSolanaWallet();
	const { disconnect } = useDisconnect();
	const account = useAccountStore((state) => state.account);
	const isAuthenticated = useAccountStore((state) => state.isAuthenticated);
	const me = useAccountStore((state) => state.me) as Me;
	const logout = useAccountStore((state) => state.logout);
	const { loading: planLoading, tier, isFree, canUpgrade, isPayg } = useCanUpgrade();

	const planLabel = planLoading || isPayg ? null : isFree ? "Free" : `${tier} plan`;
	const showUpgrade = !!onUpgrade && canUpgrade;
	// On the top tier there's nothing to upgrade to, but the plans page must stay reachable
	// (manage/downgrade/cancel) — show a neutral "Plans" item instead. Payg accounts have no plans.
	const showPlans = !!onUpgrade && !canUpgrade && !planLoading && !isPayg;
	const handleUpgrade = () => {
		onAction?.();
		onUpgrade?.();
	};

	// No session and no connected wallet → offer sign-in (or nothing if the app didn't provide a handler).
	if (!account?.address && !isAuthenticated) {
		if (!onSignIn) return null;
		return (
			<Button
				variant="outline"
				className="w-full justify-center"
				onClick={() => {
					onAction?.();
					onSignIn();
				}}
			>
				Sign in
			</Button>
		);
	}

	// Identity address: prefer the live connected wallet, else the wallet address from the shared
	// cookie session (`me`). The wallet connection is per-origin (thirdweb stores it per domain) while
	// the session is shared across LibertAI apps — so this keeps the account chip identical everywhere,
	// even on an app where the wallet hasn't been (re)connected.
	const address = account?.address ?? me?.address ?? undefined;
	const isWallet = !!address;
	// Prefer the user's chosen display name everywhere; fall back to ENS/address (wallet) or email.
	const label = isWallet
		? (me?.display_name ?? ens?.displayName ?? ens?.name ?? formatAddress(address!))
		: (me?.display_name ?? me?.email ?? "Account");
	// An account can hold both a wallet and an OAuth identity, so this can't branch on isWallet:
	// the OAuth picture is explicit, ENS is only the wallet's fallback.
	const avatarSrc = me?.avatar_url ?? (isWallet ? ens?.avatar : undefined);

	// Secondary identifier for the top of the dropdown. Only meaningful when the button already shows a
	// chosen display name — then we surface the email (or cropped wallet address) underneath for context.
	// Otherwise the button itself is already the email/address, so we show nothing.
	const secondaryId = me?.email ?? (address ? formatAddress(address) : null);
	const showSecondary = !!me?.display_name && !!secondaryId;

	const handleSignOut = async () => {
		onAction?.();
		// Cookie-based: end the server session, then drop any connected wallet.
		await logout();
		if (thirdwebAccount !== undefined && evmWallet !== undefined) {
			disconnect(evmWallet);
		} else if (solanaWallet.wallet !== null) {
			await solanaWallet.disconnect();
		}
		onSignedOut?.();
	};

	return (
		<DropdownMenu>
			{/* Full-width trigger so the dropdown (sized to the trigger width) lines up with this chip.
			    The upgrade shortcut is an absolutely-positioned sibling, never nested inside the trigger
			    <button> — a <button> in a <button> is invalid HTML and breaks hydration. */}
			<div className="relative w-full">
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						className={`flex items-center gap-3 px-3 py-2 w-full min-w-0 justify-start h-auto rounded-md border border-border ${
							showUpgrade ? "pr-10" : ""
						}`}
					>
						<ProfileAvatar src={avatarSrc} address={address} size="md" />
						<div className="flex flex-col items-start flex-1 min-w-0">
							<div className="text-md font-medium truncate w-full text-left">{label}</div>
							{planLabel && (
								<div className="text-xs text-muted-foreground leading-tight truncate w-full text-left capitalize">
									{planLabel}
								</div>
							)}
						</div>
					</Button>
				</DropdownMenuTrigger>
				{showUpgrade && (
					<Button
						variant="ghost"
						size="icon"
						className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
						aria-label="Upgrade plan"
						title="Upgrade plan"
						onClick={handleUpgrade}
					>
						<ArrowUpCircle className="h-4 w-4" />
					</Button>
				)}
			</div>
			<DropdownMenuContent align="end" className="w-(--radix-dropdown-menu-trigger-width)">
				{showSecondary && (
					<div className="px-2 py-1.5">
						<p className="text-sm text-muted-foreground truncate">{secondaryId}</p>
					</div>
				)}

				{showSecondary && <DropdownMenuSeparator />}

				{showUpgrade && (
					<DropdownMenuItem onClick={handleUpgrade} className="cursor-pointer gap-2">
						<ArrowUpCircle className="h-4 w-4" />
						Upgrade plan
					</DropdownMenuItem>
				)}

				{showPlans && (
					<DropdownMenuItem onClick={handleUpgrade} className="cursor-pointer gap-2">
						<Zap className="h-4 w-4" />
						Plans
					</DropdownMenuItem>
				)}

				{items.map((item) => (
					<DropdownMenuItem
						key={item.label}
						onClick={() => {
							onAction?.();
							item.onSelect();
						}}
						className="cursor-pointer gap-2"
						variant={item.destructive ? "destructive" : "default"}
					>
						{item.icon}
						{item.label}
					</DropdownMenuItem>
				))}

				<DropdownMenuItem asChild className="cursor-pointer gap-2">
					<a href={`mailto:${SUPPORT_EMAIL}`} onClick={() => onAction?.()}>
						<Mail className="h-4 w-4" />
						Contact support
					</a>
				</DropdownMenuItem>

				<DropdownMenuSeparator />

				<DropdownMenuItem onClick={handleSignOut} className="cursor-pointer gap-2">
					<LogOut className="h-4 w-4" />
					Log out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
