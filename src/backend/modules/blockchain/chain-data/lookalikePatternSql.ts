/**
 * @fileoverview The lookalike pattern of an address: its first and last four
 * characters, the resemblance address poisoning relies on.
 *
 * The rule lives beside the table definitions rather than with the queries,
 * because `tron._transfer` carries a skip index on this exact expression.
 * ClickHouse uses that index only when a query's filter is written as the
 * same expression, so the index definition and every query that wants the
 * index must build it from {@link lookalikePatternSql}. `chain-query/lookalikes.ts`
 * re-exports both functions for the query code.
 *
 * @module backend/modules/blockchain/chain-data/lookalikePatternSql
 */

/** Characters compared at each end. Four at the start includes the leading `T`. */
const EDGE_CHARACTERS = 4;

/**
 * The ClickHouse expression giving an address column's lookalike pattern.
 *
 * @param column - The column holding the address. Always a constant in the
 *                 calling code, never caller input.
 * @returns The SQL expression.
 */
export function lookalikePatternSql(column: string): string {
    return `concat(substring(${column}, 1, ${EDGE_CHARACTERS}), right(${column}, ${EDGE_CHARACTERS}))`;
}

/**
 * The lookalike pattern of one address, computed in code.
 *
 * Gives the same text {@link lookalikePatternSql} computes in ClickHouse, so a
 * query can compare a column's pattern with a known address's pattern passed
 * as a parameter.
 *
 * @param address - A base58 address.
 * @returns Its first and last characters, joined.
 */
export function lookalikePattern(address: string): string {
    return address.slice(0, EDGE_CHARACTERS) + address.slice(-EDGE_CHARACTERS);
}
