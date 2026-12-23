import assert from 'node:assert/strict';
import test from 'node:test';
import { Address } from '@ton/core';
import { formatTonWalletAddress } from '../src/lib/tonWalletAddress.ts';

test('friendly non-bounceable wallet addresses decode to their original Mainnet raw address', () => {
  for (const fill of [0, 1, 127, 255]) {
    const rawAddress = new Address(0, Buffer.alloc(32, fill));
    const friendlyAddress = formatTonWalletAddress(rawAddress.toRawString());

    assert.match(friendlyAddress, /^UQ/);
    assert.equal(
      Address.parse(friendlyAddress).toRawString(),
      rawAddress.toRawString(),
    );
  }
});
