/** Random UUID v4. Uses crypto.getRandomValues when the runtime has it (Hermes may not), else Math.random. */
export declare function uuid(random?: () => number): string;
export declare const UUID_RE: RegExp;
/** FNV-1a 32-bit — stable, fast, not cryptographic (sampling buckets, error grouping). */
export declare function fnv1a(text: string): number;
/** MurmurHash3 finalizer: spreads FNV output so high bits are uniform (needed for sampling thresholds). */
export declare function mix32(h: number): number;
/** SHA-256 of a UTF-8 string, hex. Used to pseudonymize the app's user id (never sent in clear). */
export declare function sha256Hex(message: string): string;
export declare function utf8(text: string): Uint8Array;
