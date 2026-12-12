import { useState } from 'react';
import { useTranslation } from '@/i18n/useTranslation';
import { Checkbox } from '@/ui/Checkbox';
import { DialogBackdrop } from '@/ui/DialogBackdrop';
import { DialogHead } from '@/ui/DialogHead';
import type { BoardItem } from './boardItems';

interface Props {
  title: string;
  sessions: Pick<BoardItem, 'key' | 'title'>[];
  onClose: () => void;
  archive: (id: string) => Promise<void>;
  onComplete: (count: number) => void;
}

export function TaskCompletionDialog({ title, sessions, archive, onClose, onComplete }: Props) {
  const { t, lang } = useTranslation();
  const zh = lang.startsWith('zh');
  const [include, setInclude] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<typeof sessions | null>(null);
  const pending = failed ?? sessions;
  const close = () => { if (!busy) onClose(); };

  const submit = async () => {
    if (busy) return;
    if (!include) {
      onComplete(sessions.length - pending.length);
      return;
    }
    setBusy(true);
    const remaining = [];
    for (const item of pending) {
      try { await archive(item.key); }
      catch { remaining.push(item); }
    }
    setBusy(false);
    if (!remaining.length) onComplete(sessions.length);
    else setFailed(remaining);
  };

  return (
    <DialogBackdrop className="bd-modal-backdrop vh-dialog-overlay" onClose={close}>
      <div className="bd-modal vh-dialog" role="dialog" aria-modal="true" aria-labelledby="bd-finish-title"
        aria-busy={busy} onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close(); }
        }}>
        <DialogHead title={t('board.markDone')} titleId="bd-finish-title" onClose={close} />
        <strong className="bd-finish-title">{title}</strong>
        {failed && <p role="alert" className="bd-finish-error">
          {zh ? `${pending.length} 个会话归档失败。任务仍然打开，可以重试。`
            : `${pending.length} failed to archive. The task is still open. You can retry.`}
        </p>}
        <Checkbox className="bd-finish-option" checked={include} disabled={busy} onCheckedChange={setInclude}>
          {t('board.taskDoneSessionsPrompt', { count: pending.length })}
        </Checkbox>
        {include && (
          <ul className="bd-finish-sessions">
            {pending.map(item => <li key={item.key}>{item.title || t('session.newChat')}</li>)}
          </ul>
        )}
        <div className="bd-modal-actions vh-dialog-foot">
          <button type="button" className="bd-btn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
          <button type="button" className={include ? 'bd-btn bd-finish-danger' : 'bd-btn bd-btn--primary'}
            disabled={busy} onKeyDown={event => {
              // Preserve the destructive confirmation guard. Space still activates the focused button.
              if (include && event.key === 'Enter') event.preventDefault();
            }} onClick={() => void submit()}>
            {busy ? (zh ? '正在归档…' : 'Archiving…')
              : include ? (zh ? '停止会话并完成' : 'Stop sessions and finish')
                : (zh ? '仅完成任务' : 'Finish task only')}
          </button>
        </div>
      </div>
    </DialogBackdrop>
  );
}
