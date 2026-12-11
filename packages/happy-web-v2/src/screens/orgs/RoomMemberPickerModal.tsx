import { useMemo, useState } from 'react';
import { Bot, Check, Search, UserPlus, Users, X } from 'lucide-react';
import type { OrgAgentView, OrgMemberView } from '@slopus/happy-wire';
import { Button } from '@/ui';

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

    const eligibleMembers = useMemo(
        () => activeMembers.filter((m) => !existingHumanIds.has(m.accountId)),
        [activeMembers, existingHumanIds],
    );

    const q = query.trim().toLowerCase();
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

    const allEligibleHumansPicked = eligibleMembers.length > 0 && eligibleMembers.every((m) => pickedHumans.includes(m.accountId));

    const toggleAllHumans = () => {
        if (allEligibleHumansPicked) {
            setPickedHumans([]);
        } else {
            setPickedHumans(eligibleMembers.map((m) => m.accountId));
        }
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
    const memberById = useMemo(() => new Map(members.map((m) => [m.accountId, m])), [members]);
    const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

    return (
        <div className="org-modal-backdrop" role="dialog" aria-modal="true" data-batch-invite-modal onClick={onClose}>
            <div className="org-picker-modal" onClick={(e) => e.stopPropagation()}>
                <div className="org-picker-header">
                    <div className="org-row-title" style={{ fontWeight: 600, fontSize: 15 }}>
                        <UserPlus size={16} />
                        <span>{title}</span>
                    </div>
                    <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                        <X size={16} />
                    </button>
                </div>

                <div className="org-picker-body">
                    {/* Left pane: Search + checkable Humans & Agents (with already-in-room marked disabled) */}
                    <div className="org-picker-left">
                        <div className="org-picker-search">
                            <Search size={14} className="org-picker-search-icon" />
                            <input
                                type="text"
                                className="org-picker-search-input"
                                value={query}
                                autoFocus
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
                                                    ? (zh ? '取消全选' : 'Clear all')
                                                    : (zh ? `全选未入群 (${eligibleMembers.length})` : `Select all (${eligibleMembers.length})`)}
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
                                                disabled={alreadyIn}
                                                className={`org-picker-item ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-already-in' : ''}`}
                                                data-picker-human={m.accountId}
                                                data-already-in={alreadyIn ? '1' : undefined}
                                                onClick={() => toggleHuman(m.accountId)}
                                            >
                                                <span className={`org-checkbox ${checked ? 'is-checked' : ''} ${alreadyIn ? 'is-disabled' : ''}`}>
                                                    {checked && <Check size={11} />}
                                                </span>
                                                <span className="org-avatar org-avatar--sm">{initialsOf(m.displayName)}</span>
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
                                    {zh ? '在左侧勾选要拉入群聊的同事或 Agent' : 'Pick colleagues or agents from the left'}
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
                                                <button type="button" className="org-chip-remove" onClick={() => toggleHuman(uid)}>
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
                                                <button type="button" className="org-chip-remove" onClick={() => toggleAgent(aid)}>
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

                <div className="org-picker-footer">
                    <Button variant="ghost" size="sm" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
                    <Button
                        size="sm"
                        data-picker-confirm
                        disabled={totalSelected === 0 || submitting}
                        onClick={() => void onConfirm({ accountIds: pickedHumans, agentIds: pickedAgents })}
                    >
                        {confirmLabel(totalSelected)}
                    </Button>
                </div>
            </div>
        </div>
    );
}
