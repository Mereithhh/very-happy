/** Search changes what "Select all" means. Preserve picks outside the current results. */
export function toggleVisibleMembers(selected: string[], visible: string[]): string[] {
    const picked = new Set(selected);
    const all = visible.every((id) => picked.has(id));
    for (const id of visible) {
        if (all) picked.delete(id);
        else picked.add(id);
    }
    return [...picked];
}
