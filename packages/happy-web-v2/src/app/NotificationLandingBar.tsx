/**
 * B-990: the row above the shell after a notification tap —
 * 「问主 agent 这是怎么回事」 hands the landing page's ids to the main agent
 * (prefilled, not sent). Shown only while the user is still on the page the
 * tap opened; navigating away or ✕ clears it. Takes its own row like the
 * network bar, so it never covers a page header.
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Bell, X } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { NotificationAskMainAgent } from '@/assistant/askMainAgentEntries';
import { clearNotificationLanding, landingPathOf, useNotificationLanding } from './notificationLanding';
import './notificationLandingBar.css';

export function NotificationLandingBar() {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const landing = useNotificationLanding();
    const location = useLocation();
    const here = landingPathOf(location.pathname);
    const onPage = !!landing && landing.path === here;

    // the user moved on: the offer was about the page the tap opened
    useEffect(() => {
        if (landing && !onPage) clearNotificationLanding();
    }, [landing, onPage]);
    useEffect(() => {
        const root = document.documentElement;
        if (onPage) root.dataset.landBar = '';
        else delete root.dataset.landBar;
        return () => { delete root.dataset.landBar; };
    }, [onPage]);

    if (!landing || !onPage) return null;
    const what = landing.title?.trim();
    return (
        <div className="land-bar" role="region" aria-label={zh ? '来自通知' : 'From a notification'} data-testid="notification-landing-bar">
            <Bell size={13} aria-hidden />
            <span className="land-bar-text">{what ? (zh ? `来自通知：${what}` : `From a notification: ${what}`) : (zh ? '你从通知点进来' : 'You opened this from a notification')}</span>
            <NotificationAskMainAgent landing={landing} onAsked={clearNotificationLanding} />
            <button type="button" className="land-bar-close" onClick={clearNotificationLanding}
                aria-label={zh ? '关闭' : 'Dismiss'} title={zh ? '关闭' : 'Dismiss'}><X size={14} /></button>
        </div>
    );
}
