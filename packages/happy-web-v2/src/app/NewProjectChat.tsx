import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FolderKanban, MessageSquarePlus, Plus, SlidersHorizontal } from 'lucide-react';
import type { RecentMachinePath } from '@/utils/quickChat';
import { useProjects } from '@/sync/projects';
import { useTranslation } from '@/i18n/useTranslation';
import { ActionDropdownMenu, Button, type MenuItemDef } from '@/ui';
import { newSessionInProject } from '@/screens/projects/projectActions';
import { NewSessionModal } from '@/screens/sessions/NewSessionModal';
import { flushPendingDrafts } from './draftFlush';
import { createChatOrConfigure, useNewChatPending } from './newChat';

/** Open the target's own draft. Retargeting the current record would also
 * carry its attachments, account, and unsent text into a different project. */
export function NewProjectChat({ draft }: { draft?: { projectId?: string; target: RecentMachinePath } }) {
    const { lang, t } = useTranslation();
    const zh = lang.startsWith('zh');
    const navigate = useNavigate();
    const location = useLocation();
    const pending = useNewChatPending();
    const snapshot = useProjects();
    const [dialog, setDialog] = useState<{ target?: RecentMachinePath; projectId?: string } | null>(null);
    const projects = snapshot.status === 'ready' ? snapshot.projects.filter((p) => !p.archivedAt) : [];
    const items: MenuItemDef[] = [
        ...(!draft ? [{ key: 'here', label: zh ? '在当前目录新建' : 'New chat here', icon: MessageSquarePlus,
            onSelect: () => void createChatOrConfigure(navigate, (target) => setDialog({ target }), { location }) }] : []),
        ...projects.map((project) => ({
            key: `project-${project.id}`, label: project.name, icon: FolderKanban,
            checked: project.id === draft?.projectId,
            onSelect: () => {
                if (draft && draft.projectId === project.id) return;
                flushPendingDrafts();
                newSessionInProject(project, navigate, (target) => setDialog({ target, projectId: project.id }));
            },
        })),
        { key: 'configure', separatorBefore: projects.length > 0, label: t('newSessionModal.advancedTitle'),
            icon: SlidersHorizontal, onSelect: () => setDialog(draft ?? {}) },
    ];
    const title = draft ? (zh ? '切换项目' : 'Switch project') : t('sidebar.newSession');
    return <>
        <ActionDropdownMenu items={items} align="end" sheetTitle={title}>
            {draft ? <Button size="sm" variant="ghost" disabled={pending}>{title}</Button> :
                <button type="button" className="wb-tabbar-more" disabled={pending} aria-label={title} title={title} data-wb-new-chat>
                    <Plus size={16} aria-hidden />
                </button>}
        </ActionDropdownMenu>
        {dialog && <NewSessionModal initialLocation={dialog.target} initialProjectId={dialog.projectId} onClose={() => setDialog(null)} />}
    </>;
}
