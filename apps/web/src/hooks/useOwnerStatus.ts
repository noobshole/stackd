'use client';

import { useQuery } from '@tanstack/react-query';
import { fetchOwnerStatus, type OwnerStatus } from '@/lib/verify';

/** The query key, so a payout can refresh it. */
export const ownerStatusKey = (wallet: string | null) => ['owner-status', wallet] as const;

/**
 * Owner status on Base: the terms alone with no wallet, and per brand with
 * one. While a hold period is running it refreshes every minute, so the card
 * turns to Owner on its own. A failed read shows nothing: it never blocks a
 * receipt.
 */
export function useOwnerStatus(enabled: boolean, wallet: string | null): OwnerStatus | null {
  const query = useQuery({
    queryKey: ownerStatusKey(wallet),
    queryFn: () => fetchOwnerStatus(wallet),
    enabled,
    staleTime: 30_000,
    retry: 1,
    refetchInterval: (q) => {
      const waiting = q.state.data?.brands.some((b) => b.paid && b.kept && !b.owner);
      return waiting ? 60_000 : false;
    },
  });
  return enabled ? (query.data ?? null) : null;
}
