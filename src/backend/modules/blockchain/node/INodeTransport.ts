/**
 * @fileoverview The two kinds of request the blockchain node service sends.
 *
 * The service reads many endpoints and returns everything each one replies,
 * so it names the endpoint rather than depending on a client method per
 * endpoint. Keeping this to an interface lets tests hand the service canned
 * replies, and lets a different node provider stand in for TronGrid.
 */

/**
 * Sends read requests to a TRON node and to its indexed history API.
 *
 * Both methods parse the reply with exact integers, so an int64 above 2^53
 * arrives as a decimal string, and both throw on failure rather than
 * returning an empty reply.
 */
export interface INodeTransport {
    /**
     * Send one request to a java-tron HTTP endpoint.
     *
     * @param path - The endpoint, such as `/wallet/getaccount`.
     * @param payload - The request body.
     * @returns The reply as the node sent it.
     */
    nodePost<T>(path: string, payload: Record<string, unknown>): Promise<T>;

    /**
     * Send one request to the indexed history API.
     *
     * @param path - The endpoint, such as `/v1/accounts/<address>/transactions`.
     * @param params - The query string parameters.
     * @returns The reply as the index sent it.
     */
    indexGet<T>(path: string, params: Record<string, string | number | boolean>): Promise<T>;
}
