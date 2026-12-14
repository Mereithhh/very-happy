/**
 * ModeMenu — a small labelled dropdown (Radix) used for model / permission /
 * effort selection in the composer status row.
 */
import type { ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { TouchSafeDropdownRoot, TouchSafeDropdownTrigger } from '@/ui/Menu';
import { Check, ChevronDown } from 'lucide-react';
import type { ModeOption } from '@/components/modelModeOptions';
import { Spinner } from '@/ui';
import './modemenu.css';

export interface ModeMenuFooter {
    note: string;
    action?: { label: string; onSelect: () => void };
}

export function ModeMenu({
    label,
    options,
    value,
    onChange,
    busy = false,
    subtitle,
    icon,
    footer,
}: {
    icon?: ReactNode;
    label: string;
    options: ModeOption[];
    value: string | null;
    onChange: (key: string) => void;
    busy?: boolean;
    /** B-262: honest CLI-confirmation note (mono, neutral) — e.g. "· 未确认". */
    subtitle?: string;
    /** B-1063: scope note + explicit action to save the current mode as new-session default. */
    footer?: ModeMenuFooter;
}) {
    if (options.length === 0) return null;
    const current = options.find((o) => o.key === value) ?? options[0];

    return (
        <TouchSafeDropdownRoot>
            <TouchSafeDropdownTrigger asChild>
                <button type="button" className="mm-trigger" aria-label={label} title={`${current?.name ?? value}${subtitle ? ` ${subtitle}` : ''}`} disabled={busy} aria-busy={busy}>
                    {icon && <span className="mm-icon">{icon}</span>}
                    <span className="mm-k">{label}</span>
                    <span className="mm-v">{current?.name ?? value}</span>
                    {subtitle && <span className="mm-sub" title={subtitle}>{subtitle}</span>}
                    {busy ? <Spinner size={12} /> : <ChevronDown size={12} className="mm-caret" />}
                </button>
            </TouchSafeDropdownTrigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content className="mm-content" sideOffset={6} align="start">
                    {subtitle && <DropdownMenu.Label className="mm-note">{current?.name} {subtitle}</DropdownMenu.Label>}
                    {options.map((o) => (
                        <DropdownMenu.Item
                            key={o.key}
                            className="mm-item"
                            onSelect={() => onChange(o.key)}
                        >
                            <span className="mm-item-check">{o.key === current?.key && <Check size={13} />}</span>
                            <span className="mm-item-body">
                                <span className="mm-item-name">{o.name}</span>
                                {o.description && <span className="mm-item-desc">{o.description}</span>}
                            </span>
                        </DropdownMenu.Item>
                    ))}
                    {footer && (
                        <div className="mm-footer">
                            <span className="mm-footer-note">{footer.note}</span>
                            {footer.action && (
                                <DropdownMenu.Item
                                    className="mm-footer-action"
                                    onSelect={() => footer.action!.onSelect()}
                                >
                                    {footer.action.label}
                                </DropdownMenu.Item>
                            )}
                        </div>
                    )}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </TouchSafeDropdownRoot>
    );
}
