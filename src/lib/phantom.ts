interface PhantomProvider {
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect: () => Promise<{ publicKey: { toString(): string } }>;
  disconnect: () => Promise<void>;
}

export function getPhantom(): PhantomProvider | null {
  const provider = (window as unknown as { solana?: PhantomProvider }).solana;
  if (provider?.isPhantom) return provider;
  return null;
}
