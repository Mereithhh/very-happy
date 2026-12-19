import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { DialogContent } from '@/ui/DialogContent';
import { useTranslation } from '@/i18n/useTranslation';
import { browserPreferences } from '@/app/browserPreference';
import type { BrowserTarget } from '@slopus/happy-wire';
import { BrowserStrip } from './BrowserStrip';
import './sessionOptionsDialog.css';

/** The chat never renders a browser row. Only an explicit action opens controls. */
export function BrowserPanel({ sessionId, open, supported, onClose, onPreview }: {
    sessionId: string; open: boolean; supported: boolean; onClose: () => void; onPreview: () => void;
}) {
    const { t } = useTranslation();
    const [target, setTarget] = useState<BrowserTarget | null>(null);
    useEffect(() => {
        if (!supported || !open) return;
        let active = true;
        void browserPreferences.read().then(({ preference }) => {
            if (active) setTarget(preference.target);
        }).catch(() => {});
        return () => { active = false; setTarget(null); };
    }, [sessionId, open, supported]);
    if (!open) return null;
    return <Dialog.Root open onOpenChange={value => { if (!value) onClose(); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="vh-dialog-overlay so-overlay" />
            <DialogContent className="vh-dialog so-dialog browser-panel" aria-describedby={undefined}>
                <div className="vh-dialog-head">
                    <Dialog.Title className="vh-dialog-title">{t('settings.browser')}</Dialog.Title>
                    <Dialog.Close className="vh-dialog-close" aria-label={t('common.close')}><X size={18} /></Dialog.Close>
                </div>
                <BrowserStrip sessionId={sessionId} open onClose={onClose} onPreview={onPreview} target={target} />
            </DialogContent>
        </Dialog.Portal>
    </Dialog.Root>;
}
