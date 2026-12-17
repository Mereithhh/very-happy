import { useCallback, useEffect, useState } from 'react';
import { BookOpen, History, Plus, Save, Trash2 } from 'lucide-react';
import type { ContextDocRevisionView, ContextDocSummaryView, ContextDocView } from '@slopus/happy-wire';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { Button, Input, Spinner, toast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { orgCopy } from './orgCopy';
import './orgs.css';

interface ContextDocsEditorProps {
    scope: 'personal' | 'org';
    scopeId: string;
    canEdit: boolean;
    heading: string;
    description: string;
    fullScreen?: boolean;
}

export function ContextDocsEditor({ scope, scopeId, canEdit, heading, description, fullScreen = false }: ContextDocsEditorProps) {
    const { lang } = useTranslation();
    const copy = orgCopy(lang);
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
                toast.error(err instanceof Error ? err.message : copy.ctxLoadFailed);
            }
        } finally {
            setLoading(false);
        }
    }, [scope, scopeId, copy.ctxLoadFailed]);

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
            toast.success(copy.ctxSaved(res.doc.version));
        } catch (err) {
            if (err instanceof OrgApiError && err.code === 'context_version_conflict') {
                toast.error(copy.ctxConflict);
            } else {
                toast.error(err instanceof Error ? err.message : copy.ctxSaveFailed);
            }
        } finally {
            setSaving(false);
        }
    };

    const handleCreateSubdoc = async () => {
        const slug = newSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        if (!slug || slug === 'index') {
            toast.error(copy.ctxInvalidSlug);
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
            toast.success(copy.ctxCreatedSubdoc(slug));
        } catch (err) {
            toast.error(err instanceof Error ? err.message : copy.ctxCreateFailed);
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
            toast.success(copy.ctxDeletedSubdoc);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : copy.ctxDeleteFailed);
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
        <div className={fullScreen ? 'org-ctx-fullscreen' : 'org-card'} data-context-editor={fullScreen ? 'fullscreen' : 'card'}>
            <div className={fullScreen ? 'org-ctx-fs-head' : 'org-header'}>
                <div>
                    <div className="org-title">{heading}</div>
                    <div className="org-subtitle">{description}</div>
                </div>
                {canEdit && (
                    <Button variant="secondary" size="sm" onClick={() => setCreating(v => !v)}>
                        <Plus size={14} /> {copy.ctxNewSubdoc}
                    </Button>
                )}
            </div>

            {creating && canEdit && (
                <div className="org-card-row" style={fullScreen ? { margin: '0 20px' } : undefined}>
                    <div className="org-form-grid" style={{ flex: 1 }}>
                        <Input
                            placeholder={copy.ctxSlugPlaceholder}
                            value={newSlug}
                            onChange={(e) => setNewSlug(e.target.value)}
                        />
                        <Input
                            placeholder={copy.ctxTitlePlaceholder}
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                        />
                    </div>
                    <Button size="sm" onClick={handleCreateSubdoc} disabled={saving}>{copy.ctxCreateBtn}</Button>
                </div>
            )}

            <div className={`org-ctx-layout${fullScreen ? ' org-ctx-layout--full' : ''}`}>
                <div className="org-ctx-doc-list">
                    {allSlugs.map((slug) => {
                        const meta = docs.find(d => d.slug === slug);
                        return (
                            <button
                                key={slug}
                                type="button"
                                className={`org-room-item ${selectedSlug === slug ? 'org-room-item--active' : ''}`}
                                aria-current={selectedSlug === slug ? 'page' : undefined}
                                onClick={() => setSelectedSlug(slug)}
                            >
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500, fontSize: 13 }}>
                                    <BookOpen size={13} /> {slug === 'index' ? copy.ctxIndexLabel : slug}
                                </span>
                                <span className="org-faint">
                                    {meta ? `v${meta.version} · ${meta.sizeBytes}B` : copy.ctxNotCreated}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div className="org-ctx-editor-pane">
                    {loading ? (
                        <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}><Spinner /></div>
                    ) : (
                        <>
                            <div className="org-header" style={{ alignItems: 'center' }}>
                                <div className="org-header-grow">
                                    <Input
                                        value={title}
                                        onChange={(e) => setTitle(e.target.value)}
                                        disabled={!canEdit}
                                        placeholder={copy.ctxDocTitlePlaceholder}
                                    />
                                </div>
                                <div className="org-actions">
                                    <span className="org-badge">
                                        {doc ? `v${doc.version}` : copy.ctxDraft} · {byteCount}B
                                    </span>
                                    {doc && (
                                        <Button variant="ghost" size="sm" onClick={toggleRevisions}>
                                            <History size={14} /> {copy.ctxHistoryBtn}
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
                                    ? copy.ctxIndexContentPlaceholder
                                    : copy.ctxSubdocContentPlaceholder}
                            />

                            {canEdit && (
                                <div className="org-header" style={{ alignItems: 'center' }}>
                                    <div className="org-header-grow">
                                        <Input
                                            value={summary}
                                            onChange={(e) => setSummary(e.target.value)}
                                            placeholder={copy.ctxSummaryPlaceholder}
                                        />
                                    </div>
                                    <Button onClick={handleSave} disabled={saving}>
                                        <Save size={14} /> {saving ? copy.saving : copy.save}
                                    </Button>
                                </div>
                            )}

                            {revisions && (
                                <div className="org-ctx-revisions">
                                    <div className="org-field-label">{copy.ctxRevHeading(revisions.length)}</div>
                                    {revisions.length === 0 ? (
                                        <div className="org-muted">{copy.ctxRevEmpty}</div>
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
                                                    {copy.ctxLoadRev}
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
