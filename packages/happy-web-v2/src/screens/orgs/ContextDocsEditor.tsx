import { useCallback, useEffect, useState } from 'react';
import { BookOpen, History, Plus, Save, Trash2 } from 'lucide-react';
import type { ContextDocRevisionView, ContextDocSummaryView, ContextDocView } from '@slopus/happy-wire';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { Button, Input, Spinner, toast } from '@/ui';
import './orgs.css';

interface ContextDocsEditorProps {
    scope: 'personal' | 'org';
    scopeId: string;
    canEdit: boolean;
    heading: string;
    description: string;
}

export function ContextDocsEditor({ scope, scopeId, canEdit, heading, description }: ContextDocsEditorProps) {
    const [docs, setDocs] = useState<ContextDocSummaryView[]>([]);
    const [selectedSlug, setSelectedSlug] = useState<string>('index');
    const [doc, setDoc] = useState<ContextDocView | null>(null);
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [summary, setSummary] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [creating, setCreating] = useState(false);
    const [newSlug, setNewSlug] = useState('');
    const [newTitle, setNewTitle] = useState('');
    const [revisions, setRevisions] = useState<ContextDocRevisionView[] | null>(null);

    const loadList = useCallback(async () => {
        const res = await apiOrgs.listContextDocs();
        const filtered = res.docs.filter(d => d.scope === scope && (scope === 'personal' || d.scopeId === scopeId));
        setDocs(filtered);
        return filtered;
    }, [scope, scopeId]);

    const loadDoc = useCallback(async (slug: string) => {
        setLoading(true);
        setRevisions(null);
        try {
            const res = await apiOrgs.getContextDoc(scope, scopeId, slug);
            setDoc(res.doc);
            setTitle(res.doc.title);
            setContent(res.doc.content);
            setSummary('');
        } catch (err) {
            if (err instanceof OrgApiError && err.status === 404 && slug === 'index') {
                setDoc(null);
                setTitle(scope === 'personal' ? 'Personal Global Context' : 'Organization Context');
                setContent('');
            } else {
                toast.error(err instanceof Error ? err.message : '加载文档失败');
            }
        } finally {
            setLoading(false);
        }
    }, [scope, scopeId]);

    useEffect(() => {
        void loadList().catch(() => {});
        void loadDoc(selectedSlug);
    }, [loadList, loadDoc, selectedSlug]);

    const handleSave = async () => {
        if (!canEdit || saving) return;
        setSaving(true);
        try {
            const res = await apiOrgs.putContextDoc(scope, scopeId, selectedSlug, {
                title: title.trim() || selectedSlug,
                content,
                ...(doc ? { expectedVersion: doc.version } : {}),
                ...(summary.trim() ? { summary: summary.trim() } : {}),
            });
            setDoc(res.doc);
            setSummary('');
            await loadList();
            toast.success(`已保存 v${res.doc.version}`);
        } catch (err) {
            if (err instanceof OrgApiError && err.code === 'context_version_conflict') {
                toast.error('文档已被他人更新，请刷新后重试');
            } else {
                toast.error(err instanceof Error ? err.message : '保存失败');
            }
        } finally {
            setSaving(false);
        }
    };

    const handleCreateSubdoc = async () => {
        const slug = newSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        if (!slug || slug === 'index') {
            toast.error('请输入有效的子文档 slug（小写字母/数字/连字符）');
            return;
        }
        setSaving(true);
        try {
            await apiOrgs.putContextDoc(scope, scopeId, slug, {
                title: newTitle.trim() || slug,
                content: `# ${newTitle.trim() || slug}\n\n`,
                summary: 'Initial sub-document',
            });
            setCreating(false);
            setNewSlug('');
            setNewTitle('');
            await loadList();
            setSelectedSlug(slug);
            toast.success(`已创建子文档 ${slug}`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : '创建失败');
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteSubdoc = async () => {
        if (!canEdit || selectedSlug === 'index') return;
        setSaving(true);
        try {
            await apiOrgs.deleteContextDoc(scope, scopeId, selectedSlug);
            await loadList();
            setSelectedSlug('index');
            toast.success('已删除子文档');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : '删除失败');
        } finally {
            setSaving(false);
        }
    };

    const toggleRevisions = async () => {
        if (revisions) {
            setRevisions(null);
            return;
        }
        try {
            const res = await apiOrgs.listContextRevisions(scope, scopeId, selectedSlug);
            setRevisions(res.revisions);
        } catch {
            setRevisions([]);
        }
    };

    const byteCount = new TextEncoder().encode(content).length;
    const allSlugs = Array.from(new Set(['index', ...docs.map(d => d.slug)]));

    return (
        <div className="org-card">
            <div className="org-header">
                <div>
                    <div className="org-title">{heading}</div>
                    <div className="org-subtitle">{description}</div>
                </div>
                {canEdit && (
                    <Button variant="secondary" size="sm" onClick={() => setCreating(v => !v)}>
                        <Plus size={14} /> 新建子文档
                    </Button>
                )}
            </div>

            {creating && canEdit && (
                <div className="org-card-row">
                    <div className="org-form-grid" style={{ flex: 1 }}>
                        <Input
                            placeholder="slug，如 coding-style / infra"
                            value={newSlug}
                            onChange={(e) => setNewSlug(e.target.value)}
                        />
                        <Input
                            placeholder="标题，如 工程规范"
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                        />
                    </div>
                    <Button size="sm" onClick={handleCreateSubdoc} disabled={saving}>创建</Button>
                </div>
            )}

            <div className="org-ctx-layout">
                <div className="org-rooms-sidebar">
                    {allSlugs.map((slug) => {
                        const meta = docs.find(d => d.slug === slug);
                        return (
                            <button
                                key={slug}
                                type="button"
                                className={`org-room-item ${selectedSlug === slug ? 'org-room-item--active' : ''}`}
                                onClick={() => setSelectedSlug(slug)}
                            >
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500, fontSize: 13 }}>
                                    <BookOpen size={13} /> {slug === 'index' ? 'index (主索引)' : slug}
                                </span>
                                <span className="org-faint">
                                    {meta ? `v${meta.version} · ${meta.sizeBytes}B` : '未创建'}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {loading ? (
                        <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}><Spinner /></div>
                    ) : (
                        <>
                            <div className="org-header">
                                <Input
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                    disabled={!canEdit}
                                    placeholder="文档标题"
                                />
                                <div className="org-actions">
                                    <span className="org-badge">
                                        {doc ? `v${doc.version}` : '草稿'} · {byteCount}B
                                    </span>
                                    {doc && (
                                        <Button variant="ghost" size="sm" onClick={toggleRevisions}>
                                            <History size={14} /> 历史
                                        </Button>
                                    )}
                                    {canEdit && selectedSlug !== 'index' && doc && (
                                        <Button variant="ghost" size="sm" onClick={handleDeleteSubdoc} disabled={saving}>
                                            <Trash2 size={14} />
                                        </Button>
                                    )}
                                </div>
                            </div>

                            <textarea
                                className="org-textarea"
                                value={content}
                                onChange={(e) => setContent(e.target.value)}
                                disabled={!canEdit}
                                placeholder={selectedSlug === 'index'
                                    ? '写下你希望在所有机器、所有 Agent（Claude / Codex / Gemini / pi / Agy）自动生效的精简规则与目录…'
                                    : '子文档 Markdown 内容（Agent 通过 context_read 按需读取）…'}
                            />

                            {canEdit && (
                                <div className="org-header">
                                    <Input
                                        value={summary}
                                        onChange={(e) => setSummary(e.target.value)}
                                        placeholder="可选：本次修改说明"
                                    />
                                    <Button onClick={handleSave} disabled={saving}>
                                        <Save size={14} /> {saving ? '保存中…' : '保存'}
                                    </Button>
                                </div>
                            )}

                            {revisions && (
                                <div className="org-card">
                                    <div className="org-field-label">最近版本历史（{revisions.length}）</div>
                                    {revisions.length === 0 ? (
                                        <div className="org-muted">暂无历史版本</div>
                                    ) : revisions.map((rev) => (
                                        <div key={rev.version} className="org-card-row">
                                            <div>
                                                <div style={{ fontSize: 13, fontWeight: 500 }}>
                                                    v{rev.version} {rev.summary ? `— ${rev.summary}` : ''}
                                                </div>
                                                <div className="org-faint">{new Date(rev.createdAt).toLocaleString()}</div>
                                            </div>
                                            {canEdit && (
                                                <Button variant="ghost" size="sm" onClick={() => setContent(rev.content)}>
                                                    载入到编辑器
                                                </Button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
