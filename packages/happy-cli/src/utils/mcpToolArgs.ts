/** Resolve one logical field without choosing between conflicting inputs. */
export function readAliasedArg(args: Record<string, unknown>, canonical: string, aliases: readonly string[], example: string): unknown {
    let value = args[canonical];
    for (const alias of aliases) {
        if (args[alias] === undefined) continue;
        if (value !== undefined && value !== args[alias]) {
            throw new Error(`Conflicting values for "${canonical}" and its aliases. Pass "${canonical}" once. Example: ${example}`);
        }
        value = args[alias];
    }
    return value;
}
