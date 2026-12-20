/**
 * @fileoverview Spreads a field into a decoded object only when it has a value.
 *
 * The domain types mark a fact the node did not report as an absent field,
 * never as a field holding undefined, so a reader can test for it with `in`
 * and a serialized result carries no empty keys. Every node decoder builds
 * its object this way.
 */

/**
 * Return a one-field object when the value is present, or an empty one.
 *
 * @param key - The field name.
 * @param value - The decoded value, undefined when the node did not report it.
 * @returns An object to spread into the result.
 */
export function optionalField<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
    return value === undefined ? {} : { [key]: value } as Record<K, V>;
}
