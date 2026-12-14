import * as Dialog from '@radix-ui/react-dialog';
import { useMemo, useState } from 'react';
import { Bot, Check, Search, UserPlus, Users, X } from 'lucide-react';
import type { OrgAgentView, OrgMemberView } from '@slopus/happy-wire';
import { Button } from '@/ui/Button';
import { toggleVisibleMembers } from './inviteSelection';

interface RoomMemberPickerModalProps {
    zh: boolean;
    title: string;
    confirmLabel: (count: number) => string;
    members: readonly OrgMemberView[];
    agents: readonly OrgAgentView[];
    existingHumanIds: ReadonlySet<string>;
    existingAgentIds: ReadonlySet<string>;
    submitting?: boolean;
    onClose: () => void;
    onConfirm: (selection: { accountIds: string[]; agentIds: string[] }) => Promise<void> | void;
}

function initialsOf(name: string): string {
    const clean = name.trim();
    if (!clean) return '?';
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

/**
 * B-1037 / B-1038: Feishu-style dual-pane batch invite modal.
 * Shows ALL active org members & enabled agents: uninvited ones are checkable at the top,
 * while already-in-room entries remain visible in disabled state with an "已在群中" badge.
 */
export function RoomMemberPickerModal({
    zh,
    title,
    confirmLabel,
    members,
    agents,
    existingHumanIds,
    existingAgentIds,
    submitting = false,
    onClose,
    onConfirm,
}: RoomMemberPickerModalProps) {
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState('');
    const [pickedHumans, setPickedHumans] = useState<string[]>([]);
    const [pickedAgents, setPickedAgents] = useState<string[]>([]);

    const activeMembers = useMemo(
        () => [...members.filter((m) => m.status === 'active')].sort((a, b) => {
            const aIn = existingHumanIds.has(a.accountId) ? 1 : 0;
            const bIn = existingHumanIds.has(b.accountId) ? 1 : 0;
            if (aIn !== bIn) return aIn - bIn;
            return a.displayName.localeCompare(b.displayName);
        }),
        [members, existingHumanIds],
    );
    const enabledAgents = useMemo(
        () => [...agents.filter((a) => a.enabled)].sort((a, b) => {
            const aIn = existingAgentIds.has(a.id) ? 1 : 0;
            const bIn = existingAgentIds.has(b.id) ? 1 : 0;
            if (aIn !== bIn) return aIn - bIn;
            return a.handle.localeCompare(b.handle);
        }),
        [agents, existingAgentIds],
    );

    const q = query.trim().toLowerCase().replace(/^@/, '');
    const filteredMembers = useMemo(() => {
        if (!q) return activeMembers;
        return activeMembers.filter((m) =>
            m.displayName.toLowerCase().includes(q) ||
            (m.verifiedEmail ?? '').toLowerCase().includes(q) ||
            (m.username ?? '').toLowerCase().includes(q),
        );
    }, [activeMembers, q]);

    const filteredAgents = useMemo(() => {
        if (!q) return enabledAgents;
        return enabledAgents.filter((a) =>
            a.handle.toLowerCase().includes(q) ||
            a.displayName.toLowerCase().includes(q),
        );
    }, [enabledAgents, q]);

    const eligibleMembers = filteredMembers.filter(m => !existingHumanIds.has(m.accountId));
    const allEligibleHumansPicked = eligibleMembers.length > 0 && eligibleMembers.every((m) => pickedHumans.includes(m.accountId));

    const toggleAllHumans = () => {
        setPickedHumans(prev => toggleVisibleMembers(prev, eligibleMembers.map(m => m.accountId)));
    };

    const toggleHuman = (accountId: string) => {
        if (existingHumanIds.has(accountId)) return;
        setPickedHumans((prev) => prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId]);
    };

    const toggleAgent = (agentId: string) => {
        if (existingAgentIds.has(agentId)) return;
        setPickedAgents((prev) => prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId]);
    };

    const totalSelected = pickedHumans.length + pickedAgents.length;
    const exceedsLimit = pickedHumans.length > 100 || pickedAgents.length > 32;
    const memberById = useMemo(() => new Map(members.map((m) => [m.accountId, m])), [members]);
    const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

    return (
        <Dialog.Root open onOpenChange={open => { if (!open && !submitting) onClose(); }}>
          <Dialog.Portal>
          <Dialog.Overlay className="org-modal-backdrop">
            <Dialog.Content className="org-picker-modal" data-batch-invite-modal aria-describedby={undefined}
                onInteractOutside={e => { if (totalSelected || submitting) e.preventDefault(); }}
                onOpenAutoFocus={e => {
                    e.preventDefault();
                    const content = e.target as HTMLElement;
                    const focus = window.matchMedia?.('(pointer: fine)').matches ? content.querySelector('input') : null;
                    (focus || content).focus();
                }}>
                <div className="org-picker-header">
                    <Dialog.Title asChild>
                    <div className="org-row-title">
                        <UserPlus size={16} />
                        <span>{title}</span>
                    </div>
                    </Dialog.Title>
                    <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} disabled={submitting} onClick={onClose}>
                        <X size={16} />
                    </button>
                </div>

                <div className="org-picker-body" inert={submitting}>
                    {/* Left pane: Search + checkable Humans & Agents (with already-in-room marked disabled) */}
                    <div className="org-picker-left">
                        <div className="org-picker-search">
                            <Search size={14} className="org-picker-search-icon" />
                            <input
                                type="text"
                                className="org-picker-search-input"
                                value={query}
                                aria-label={zh ? '搜索成员或 Agent' : 'Search members or agents'}
                                placeholder={zh ? '搜索姓名、邮箱或 @Agent...' : 'Search name, email, or @agent...'}
                                onChange={(e) => setQuery(e.target.value)}
                            />
                        </div>

                        <div className="org-picker-list">
                            {filteredMembers.length > 0 && (
                                <div className="org-picker-group">
                                    <div className="org-picker-group-head">
                                        <span>
                                            <Users size={12} /> {zh ? `组织成员 (${filteredMembers.length})` : `Members (${filteredMembers.length})`}
                                        </span>
                                        {eligibleMembers.length > 0 && (
                                            <button
                                                type="button"
                                                className="org-link-btn"
                                                data-picker-select-all
                                                onClick={toggleAllHumans}
                                            >
                                                {allEligibleHumansPicked
                                                    ? (zh ? '取消选中结果' : 'Unselect results')
                                                    : (zh ? `全选结果 (${eligibleMembers.length})` : `Select all (${eligibleMembers.length})`)}
                                            </button>
                                        )}
                                    </div>
                                    {filteredMembers.map((m) => {
                                        const alreadyIn = existingHumanIds.has(m.accountId);
                                        const checked = alreadyIn || pickedHumans.includes(m.accountId);
                                        return (
                                            <button
                                                key={m.accountId}
                                                type="button"
                                                aria-pressed={checked}
                                                disabled={alreadyIn}
                                                className={`org-picker-item ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-already-in' : ''}`}
                                                data-picker-human={m.accountId}
                                                data-already-in={alreadyIn ? '1' : undefined}
                                                onClick={() => toggleHuman(m.accountId)}
                                            >
                                                <span className={`org-checkbox ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-disabled' : ''}`}>
                                                    {checked && <Check size={11} />}
                                                </span>
                                                <span className="org-avatar org-avatar--sm" aria-hidden>{initialsOf(m.displayName)}</span>
                                                <span className="org-picker-item-meta">
                                                    <span className="org-picker-item-name">{m.displayName}</span>
                                                    {m.verifiedEmail && <span className="org-picker-item-sub">{m.verifiedEmail}</span>}
                                                </span>
                                                {alreadyIn && (
                                                    <span className="org-badge org-picker-in-badge">{zh ? '已在群中' : 'In room'}</span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {filteredAgents.length > 0 && (
                                <div className="org-picker-group">
                                    <div className="org-picker-group-head">
                                        <span>
                                            <Bot size={12} /> {zh ? `组织 Agent (${filteredAgents.length})` : `Org Agents (${filteredAgents.length})`}
                                        </span>
                                    </div>
                                    {filteredAgents.map((a) => {
                                        const alreadyIn = existingAgentIds.has(a.id);
                                        const checked = alreadyIn || pickedAgents.includes(a.id);
                                        return (
                                            <button
                                                key={a.id}
                                                type="button"
                                                aria-pressed={checked}
                                                disabled={alreadyIn}
                                                className={`org-picker-item ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-already-in' : ''}`}
                                                data-picker-agent={a.id}
                                                data-already-in={alreadyIn ? '1' : undefined}
                                                onClick={() => toggleAgent(a.id)}
                                            >
                                                <span className={`org-checkbox ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-disabled' : ''}`}>
                                                    {checked && <Check size={11} />}
                                                </span>
                                                <span className="org-avatar org-avatar--sm org-avatar--bot">
                                                    <Bot size={13} />
                                                </span>
                                                <span className="org-picker-item-meta">
                                                    <span className="org-picker-item-name">
                                                        @{a.handle}
                                                        <span className={`org-dot ${a.online ? 'org-dot--live' : ''}`} />
                                                    </span>
                                                    <span className="org-picker-item-sub">{a.displayName} · {a.harness}</span>
                                                </span>
                                                {alreadyIn && (
                                                    <span className="org-badge org-picker-in-badge">{zh ? '已在群中' : 'In room'}</span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {filteredMembers.length === 0 && filteredAgents.length === 0 && (
                                <div className="org-picker-empty">
                                    {zh ? '没有匹配的结果' : 'No matching members or agents'}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Right pane: Selected summary */}
                    <div className="org-picker-right">
                        <div className="org-picker-right-head">
                            <span>{zh ? `已选 (${totalSelected})` : `Selected (${totalSelected})`}</span>
                            {totalSelected > 0 && (
                                <button
                                    type="button"
                                    className="org-link-btn"
                                    onClick={() => { setPickedHumans([]); setPickedAgents([]); }}
                                >
                                    {zh ? '清空' : 'Clear'}
                                </button>
                            )}
                        </div>
                        <div className="org-picker-selected-list">
                            {totalSelected === 0 ? (
                                <div className="org-picker-empty">
                                    {zh ? '选择要添加的同事或 Agent' : 'Choose people or agents to add'}
                                </div>
                            ) : (
                                <>
                                    {pickedHumans.map((uid) => {
                                        const m = memberById.get(uid);
                                        if (!m) return null;
                                        return (
                                            <div key={uid} className="org-picker-selected-row">
                                                <span className="org-avatar org-avatar--xs">{initialsOf(m.displayName)}</span>
                                                <span className="org-picker-selected-name">{m.displayName}</span>
                                                <button type="button" className="org-chip-remove" aria-label={(zh ? "取消选择 " : "Unselect ") + m.displayName} onClick={() => toggleHuman(uid)}>
                                                    <X size={12} />
                                                </button>
                                            </div>
                                        );
                                    })}
                                    {pickedAgents.map((aid) => {
                                        const a = agentById.get(aid);
                                        if (!a) return null;
                                        return (
                                            <div key={aid} className="org-picker-selected-row">
                                                <span className="org-avatar org-avatar--xs org-avatar--bot"><Bot size={11} /></span>
                                                <span className="org-picker-selected-name">@{a.handle}</span>
                                                <button type="button" className="org-chip-remove" aria-label={(zh ? "取消选择 " : "Unselect ") + a.displayName} onClick={() => toggleAgent(aid)}>
                                                    <X size={12} />
                                                </button>
                                            </div>
                                        );
                                    })}
                                </>
                            )}
                        </div>
                    </div>
                </div>

                {exceedsLimit && <div className="org-invite-error" role="alert">
                    {zh ? '每次最多添加 100 位成员和 32 个 Agent。' : 'Add up to 100 people and 32 agents at once.'}
                </div>}
                {failed && <div className="org-invite-error" role="alert">
                    {zh ? '添加失败，已保留选择。请检查权限或网络后重试。' : 'Could not add participants. Check access or connection and try again.'}
                </div>}
                <div className="org-picker-footer">
                    <Button variant="ghost" size="sm" disabled={submitting} onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
                    <Button
                        size="sm"
                        data-picker-confirm
                        disabled={totalSelected === 0 || submitting || exceedsLimit}
                        variant="primary"
                        loading={submitting}
                        onClick={async () => {
                            setFailed(false);
                            try {
                                await onConfirm({ accountIds: pickedHumans, agentIds: pickedAgents });
                            } catch {
                                setFailed(true);
                            }
                        }}
                    >
                        {confirmLabel(totalSelected)}
                    </Button>
                </div>
            </Dialog.Content>
          </Dialog.Overlay>
          </Dialog.Portal>
        </Dialog.Root>
    );
}
