import { useEffect, useState, type RefObject } from 'react';
import { useMediaQuery } from '@/app/useMediaQuery';
import { useTranslation } from '@/i18n/useTranslation';
import { sync } from '@/sync/sync';
import { listenForPullReconnect, type PullReconnectStatus } from './pullReconnect.ts';
import './pullReconnect.css';

export function PullReconnect({ surfaceRef, scrollable = false, disabled = false }: {
  surfaceRef: RefObject<HTMLElement | null>;
  scrollable?: boolean;
  disabled?: boolean;
}) {
  const coarse = useMediaQuery('(pointer: coarse)');
  const { t } = useTranslation();
  const [status, setStatus] = useState<PullReconnectStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!coarse || disabled || !surfaceRef.current) return;
    return listenForPullReconnect(surfaceRef.current, { scrollable, show: setStatus, reconnect: sync.reconnectNow });
  }, [coarse, disabled, scrollable, surfaceRef]);

  return coarse && !disabled ? (
    <div className="pull-reconnect" role="status" data-pull-reconnect={status ?? undefined}>
      {status && <span>{t(`pullReconnect.${status}`)}</span>}
    </div>
  ) : null;
}
