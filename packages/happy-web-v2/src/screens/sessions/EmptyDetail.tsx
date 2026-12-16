import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Bot, Focus, MessageSquarePlus, PanelLeftOpen, TerminalSquare } from 'lucide-react';
import { openFlowPicker } from '@/screens/search/sessionSearchEvents';
import { Button } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { prefetchSessionDetail } from '@/app/prefetchSessionDetail';
import { createChatOrConfigure } from '@/app/newChat';
import { createTerminalOrPick } from '@/app/newTerminal';
import { useSidebarPrefs } from '@/app/useSidebarPrefs';
import { NewSessionModal } from './NewSessionModal';
import { AsciiField } from '@/ui/asciiField/AsciiField';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { askOrOpenMainAgent } from '@/assistant/mainAgentEntries';
import { useImeGuard } from '@/utils/ime';
import './emptyDetail.css';

/** B-798 P2-12: 「在左侧选择」 only holds while the list is on screen. In the
 *  drawer shell (unfolded Duo, iPad portrait) or with the sidebar collapsed it
 *  sits behind the rail button, so the copy says so and offers a button. */
export function emptyDetailListHidden(prefs: { drawer: boolean; collapsed: boolean }): boolean {
  return prefs.drawer || prefs.collapsed;
}

export function EmptyDetail() {
  const navigate = useNavigate();
  const { t, lang } = useTranslation();
  const [showNewChat, setShowNewChat] = useState(false);
  const listHidden = useSidebarPrefs((s) => emptyDetailListHidden(s));
  const showList = useSidebarPrefs((s) => s.toggleCollapsed);
  return (
    <main className="empty-detail">
      {/* B-720: full-area depth field (was B-700's single tide strip). */}
      <AsciiField preset="empty" mark />
      <div className="empty-detail__content">
        <h1>{t('emptyState.pickUpTitle')}</h1>
        <p>{t(listHidden ? 'emptyState.pickUpDescriptionListHidden' : 'emptyState.pickUpDescription')}</p>
        <div className="empty-detail__actions">
          <Button variant="primary" leftIcon={<MessageSquarePlus size={16} />} onPointerDown={prefetchSessionDetail} onClick={() => void createChatOrConfigure(navigate, () => setShowNewChat(true))}>{t('emptyState.newSession')}</Button>
          {listHidden && <Button variant="secondary" leftIcon={<PanelLeftOpen size={16} />} onClick={showList}>{t('emptyState.showList')}</Button>}
          <Button variant="secondary" leftIcon={<TerminalSquare size={16} />} onClick={() => createTerminalOrPick(navigate)}>{t('emptyState.openWebTerminal')}</Button>
          <Button variant="secondary" leftIcon={<Focus size={16} />} onClick={openFlowPicker}>
            {lang.startsWith('zh') ? '心流模式' : 'Flow mode'}
          </Button>
        </div>
        <EmptyDetailAsk copy={mainAgentCopy(lang)} lang={lang} />
      </div>
      {showNewChat && <NewSessionModal onClose={() => setShowNewChat(false)} />}
    </main>
  );
}

/**
 * B-991: 「告诉主 agent 你想做什么」 — for when the user knows the job but not the
 * machine / folder. ↵ hands the text to the main agent (prefilled, not sent).
 */
function EmptyDetailAsk({ copy, lang }: { copy: ReturnType<typeof mainAgentCopy>; lang: string }) {
  const [text, setText] = useState('');
  const ime = useImeGuard();
  return (
    <form className="empty-detail__ask" data-testid="empty-detail-ask" onSubmit={(e) => { e.preventDefault(); askOrOpenMainAgent(text, lang); setText(''); }}>
      <label className="empty-detail__ask-label" htmlFor="empty-detail-ask-input"><Bot size={14} aria-hidden />{copy.emptyDetailTitle}</label>
      <div className="empty-detail__ask-row">
        <input id="empty-detail-ask-input" className="empty-detail__ask-input" type="text" enterKeyHint="go" value={text}
          placeholder={copy.emptyDetailPlaceholder}
          onChange={(e) => setText(e.target.value)}
          onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={(e) => { if (e.key === 'Enter' && ime.isGuarded(e.nativeEvent)) e.preventDefault(); }} />
        <button type="submit" className="empty-detail__ask-send" aria-label={text.trim() ? copy.editAsk : copy.homeOpen} title={copy.editAsk}><span>{text.trim() ? copy.editAsk : copy.homeOpen}</span><ArrowRight size={18} aria-hidden /></button>
      </div>
    </form>
  );
}
