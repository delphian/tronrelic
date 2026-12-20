/**
 * @fileoverview The error the blockchain node service throws for input it will not send.
 *
 * Input that is not valid, such as a mistyped address or a limit out of range,
 * is the caller's mistake rather than an outage, and a caller such as an AI
 * tool shows its message so the input can be corrected. A separate class keeps
 * the two apart, so an outage is never reported as bad input.
 */

/**
 * Thrown by `BlockchainNodeService` when a query's input is not valid. The
 * message names the field and what it must be, and contains no internal detail.
 */
export class NodeQueryInputError extends Error {
    /**
     * @param message - What is wrong with the input and how to correct it.
     */
    constructor(message: string) {
        super(message);
        this.name = 'NodeQueryInputError';
    }
}
