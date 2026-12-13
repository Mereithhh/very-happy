import { useLayoutEffect, useRef, useState } from 'react';
import { MoreHorizontal, ShieldCheck, Archive } from 'lucide-react';
import { ActionDropdownMenu, Button, toast } from '@/ui';
import { Modal } from '@/modal';
import { apiOrgs } from '@/sync/apiOrgs';

type Props = {
    orgId: string;
    orgSlug: string;
    zh: boolean;
    disabled?: boolean;
    onConfirm: () => Promise<void>;
} & (
    | { kind: 'trust'; id: string; teamId: string; team: string; bot: string }
    | { kind: 'archive'; id: string; issueKey: string; roomId: string; updatedAt: number }
);

/** Unmount or a change of authority/target invalidates an open confirmation. */
export function ScopedApproval(props: Props) {
    const { zh, orgId, orgSlug, disabled, kind } = props;
    const [pending, setPending] = useState(false);
    const target = kind === 'trust' ? [props.teamId, props.team, props.bot] : [props.issueKey, props.roomId, props.updatedAt];
    const scope = JSON.stringify([orgId, orgSlug, kind, props.id, ...target, disabled]);
    const generation = useRef(0);
    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    useLayoutEffect(() => () => { generation.current++; }, [scope]);
    const label = kind === 'trust'
        ? (zh ? '批准并信任团队' : 'Approve and trust team')
        : (zh ? '验收通过并归档群' : 'Approve and archive room');
    const confirm = async () => {
        if (pending || disabled) return;
        const version = generation.current;
        setPending(true);
        try {
            let message: string;
            if (props.kind === 'trust') {
                message = zh
                    ? `组织 ${orgSlug} · @${props.bot}\n信任「${props.team}」后，来自该团队或共享该团队的后续交接可能免审。可在组织的 Bot 菜单中撤销。`
                    : `${orgSlug} · @${props.bot}\nFuture handoffs involving or sharing “${props.team}” may skip approval. Revoke this in the organization’s bot menu.`;
            } else {
                const { rooms } = await apiOrgs.listRooms(orgId);
                const room = rooms.find((r) => r.id === props.roomId);
                if (!room) throw new Error(zh ? '群聊不可用，请刷新后重试。' : 'Room unavailable. Refresh and retry.');
                message = zh
                    ? `组织 ${orgSlug} · ${props.issueKey}\n验收后将归档「${room.name}」。如果仍要讨论，请取消后选择「验收通过」。`
                    : `${orgSlug} · ${props.issueKey}\nThis also archives “${room.name}”. To keep chatting, cancel and select Approve.`;
            }
            if (version !== generation.current) return;
            const ok = await Modal.confirm(label, message, { destructive: true, confirmText: label, cancelText: zh ? '取消' : 'Cancel' });
            if (!ok) return;
            if (version !== generation.current) {
                toast.error(zh ? '事项已变化，请重新确认。' : 'This item changed. Review it again.');
                return;
            }
            await latest.current.onConfirm();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : (zh ? '请重试' : 'Please retry'));
        } finally {
            setPending(false);
        }
    };
    return <ActionDropdownMenu items={[{ key: kind, icon: kind === 'trust' ? ShieldCheck : Archive, label, onSelect: () => void confirm() }]}>
        <Button size="sm" variant="ghost" disabled={pending || disabled} aria-label={zh ? '更多审批选项' : 'More approval options'}>
            <MoreHorizontal size={16} aria-hidden />
        </Button>
    </ActionDropdownMenu>;
}
