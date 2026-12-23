import { Address } from '@ton/core';

export function formatTonWalletAddress(rawAddress: string): string {
  return Address.parse(rawAddress).toString({
    urlSafe: true,
    bounceable: false,
  });
}
