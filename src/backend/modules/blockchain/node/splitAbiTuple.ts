/**
 * @fileoverview Splits an ABI tuple's member list into one type per member.
 *
 * Both directions of a contract call need it: encoding the caller's arguments
 * walks a tuple's members to find the addresses in it, and decoding the result
 * renders each member by its own type.
 */

/**
 * Split a tuple's member list on its own commas only.
 *
 * A nested tuple or array carries commas of its own, so splitting the text
 * naively would cut one member into several and line the values up against the
 * wrong types.
 *
 * @param members - The text between the tuple's outer parentheses, such as `address,(uint256,bool)[]`.
 * @returns One ABI type per member, in the order the tuple declares them. Empty for an empty tuple.
 */
export function splitAbiTuple(members: string): string[] {
    const types: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < members.length; index += 1) {
        const character = members[index];
        if (character === '(' || character === '[') {
            depth += 1;
        } else if (character === ')' || character === ']') {
            depth -= 1;
        } else if (character === ',' && depth === 0) {
            types.push(members.slice(start, index));
            start = index + 1;
        }
    }
    if (members !== '') {
        types.push(members.slice(start));
    }
    return types;
}
