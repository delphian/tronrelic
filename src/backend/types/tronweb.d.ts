type TronWebAddress = {
  fromHex: (hex: string) => string;
  toHex: (base58: string) => string;
};

type TronWebUtils = {
  crypto: {
    getBase58CheckAddress: (address: string) => string;
  };
  address: TronWebAddress;
  accounts: {
    /** Generates a random keypair locally, with no network call. */
    generateAccount: () => { privateKey: string; publicKey: string; address: { base58: string; hex: string } };
  };
  abi: {
    /**
     * ABI-encodes values by their Solidity types, returning `0x`-prefixed hex.
     * A top-level `address` value may be base58, but an address inside an
     * array or tuple must already be `0x` hex. Throws when a value does not fit its type.
     */
    encodeParams: (types: string[], values: unknown[]) => string;
    /**
     * Decodes ABI-encoded `output` (`0x`-prefixed hex) by `types`. Integers
     * come back as BigNumber objects and addresses as `41`-prefixed hex.
     * Throws when the data does not decode.
     */
    decodeParams: (names: string[], types: string[], output: string, ignoreMethodHash?: boolean) => unknown[];
  };
};

declare module 'tronweb' {
  export default class TronWeb {
    constructor(options: { fullHost: string; privateKey?: string });
    static utils: TronWebUtils;
    static address: TronWebAddress;
    utils: TronWebUtils;
    address: TronWebAddress;
    trx: {
      /**
       * Recovers the base58 address that produced `signature` over `message`.
       * It does not compare against any address and never returns false: a
       * mismatched signature recovers to a different address, and a malformed
       * one throws. Callers must compare the result with the expected signer.
       */
      verifyMessageV2: (message: string, signature: string) => Promise<string>;
      /** Signs `message` locally with `privateKey` in the TronLink V2 format. */
      signMessageV2: (message: string, privateKey: string) => Promise<string>;
    };
    setHeader: (headers: Record<string, string>) => void;
  }
}
