'use client';

import { useBaseNetwork } from '@/hooks/useBaseNetwork';

/**
 * " · Base Sepolia" (or " · Base") on the landing page's status line, only while
 * the API actually pays on Base. The page itself is static, so this asks the
 * same /health the submit page does instead of baking a network into the HTML.
 */
export function BaseStatus() {
  const { network } = useBaseNetwork();
  if (!network) return null;
  return <> · {network === 'sepolia' ? 'Base Sepolia' : 'Base'}</>;
}
