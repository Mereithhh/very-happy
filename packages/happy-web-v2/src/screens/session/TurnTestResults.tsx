import { useState } from 'react';
import { ChevronRight, CircleCheck, CircleAlert, CircleHelp } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import type { TestRun } from './turnTests';

export function TurnTests({ runs }: { runs: TestRun[] }) {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const [open, setOpen] = useState(false);
    const last = runs[runs.length - 1];
    const Icon = last.outcome === 'passed' ? CircleCheck : last.outcome === 'unknown' ? CircleHelp : CircleAlert;
    const label = (run: TestRun) => {
        if (run.outcome === 'passed' && run.passed) return zh ? `${run.passed} 项测试通过` : `${run.passed} tests passed`;
        const states = zh
            ? { passed: '通过', partial: '部分执行', failed: '失败', timeout: '超时', unknown: '未确认' }
            : { passed: 'Passed', partial: 'Partial', failed: 'Failed', timeout: 'Timeout', unknown: 'Unconfirmed' };
        return [states[run.outcome], run.passed ? (zh ? `${run.passed} 项通过` : `${run.passed} passed`) : '',
            run.failed ? (zh ? `${run.failed} 项失败` : `${run.failed} failed`) : ''].filter(Boolean).join(' · ');
    };
    return <div className="tdr" data-testid="turn-tests">
        <button type="button" className="tdr-toggle tdr-tests" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon size={15} data-outcome={last.outcome} aria-hidden />
            <span>{runs.length > 1 && (zh ? `${runs.length} 次，最后一次 ` : `${runs.length} runs, last `)}{label(last)}</span>
            <span className="tdr-source">{zh ? '本地' : 'Local'}</span>
            <ChevronRight size={13} className={`tg-chevron${open ? ' is-open' : ''}`} aria-hidden />
        </button>
        {open && <div className="tdr-body">{runs.map((run, i) => <div key={i}>
            <strong>{label(run)}</strong>{run.truncated && (zh ? ' · 输出已截断' : ' · Truncated')}
            <pre className="tdr-log">{run.command}{'\n'}{run.output || (zh ? '没有可用输出' : 'No output available')}</pre>
        </div>)}</div>}
    </div>;
}
