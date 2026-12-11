'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

type Chain = 'solana' | 'base';

interface PayoutChainState {
  chain: Chain;
  setChain: (chain: Chain) => void;
}

const PayoutChainContext = createContext<PayoutChainState | null>(null);

/**
 * Which chain the submit page is paying on, for the app header. With Base chosen
 * the header's Solana "Connect wallet" button would connect the wrong wallet, so
 * the header shows the Base network instead. Every other page leaves it on Solana.
 */
export function PayoutChainProvider({ children }: { children: ReactNode }) {
  const [chain, setChain] = useState<Chain>('solana');
  const value = useMemo(() => ({ chain, setChain }), [chain]);
  return <PayoutChainContext.Provider value={value}>{children}</PayoutChainContext.Provider>;
}

/** The chain the header should reflect. */
export function useHeaderChain(): Chain {
  return useContext(PayoutChainContext)?.chain ?? 'solana';
}

/** Called by the submit page: report its chain, and hand back to Solana when it unmounts. */
export function useReportPayoutChain(chain: Chain) {
  const setChain = useContext(PayoutChainContext)?.setChain;
  useEffect(() => {
    if (!setChain) return;
    setChain(chain);
    return () => setChain('solana');
  }, [chain, setChain]);
}
