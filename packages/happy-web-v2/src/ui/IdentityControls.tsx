import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Copy, ImagePlus, X } from 'lucide-react';
import { Button } from './Button';
import './identityControls.css';

export function EditSheet({
    title,
    children,
    onClose,
    busy,
    zh,
    dirty,
}: {
    title: string;
    children: ReactNode;
    onClose: () => void;
    busy: boolean;
    zh: boolean;
    dirty: boolean;
}) {
    const [discard, setDiscard] = useState(false);
    const close = () => {
        if (busy) return;
        if (discard) setDiscard(false);
        else if (dirty) setDiscard(true);
        else onClose();
    };
    return (
        <Dialog.Root
            open
            onOpenChange={(open) => {
                if (!open) close();
            }}
        >
            <Dialog.Portal>
                <Dialog.Overlay className="id-curtain" />
                <Dialog.Content
                    className="id-sheet"
                    aria-describedby={undefined}
                    onOpenAutoFocus={(e) => {
                        e.preventDefault();
                        (e.target as HTMLElement).focus();
                    }}
                >
                    <header>
                        <Dialog.Title>{title}</Dialog.Title>
                        <button
                            type="button"
                            className="id-ghost"
                            disabled={busy}
                            onClick={close}
                            aria-label={zh ? '关闭' : 'Close'}
                        >
                            <X size={18} />
                        </button>
                    </header>
                    {discard ? (
                        <div className="id-discard" role="alert">
                            <strong>{zh ? '放弃尚未保存的修改？' : 'Discard unsaved changes?'}</strong>
                            <div className="id-actions">
                                <Button autoFocus onClick={() => setDiscard(false)}>
                                    {zh ? '继续编辑' : 'Keep editing'}
                                </Button>
                                <Button variant="danger" onKeyDown={blockDestructiveEnter} onClick={onClose}>
                                    {zh ? '放弃修改' : 'Discard'}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        children
                    )}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

export function blockDestructiveEnter(e: React.KeyboardEvent) {
    if (e.key === 'Enter') e.preventDefault();
}

export type PendingImage = { data: string; name: string };
export function AvatarUpload({
    zh,
    disabled,
    onPick,
    personal = false,
}: {
    zh: boolean;
    disabled: boolean;
    onPick: (image: PendingImage) => void;
    personal?: boolean;
}) {
    const file = useRef<HTMLInputElement>(null);
    const [error, setError] = useState('');
    const [reading, setReading] = useState(false);
    const read = async (image: File) => {
        setError('');
        if (
            !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.type) ||
            image.size > 4 * 1024 * 1024
        ) {
            setError(
                zh ? '请选择不超过 4 MB 的 PNG、JPG、WebP 或 GIF。' : 'Choose a PNG, JPG, WebP or GIF up to 4 MB.',
            );
            return;
        }
        setReading(true);
        try {
            const data = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = reject;
                reader.readAsDataURL(image);
            });
            const preview = new Image();
            preview.src = data;
            await preview.decode();
            onPick({ data, name: image.name });
        } catch {
            setError(zh ? '图片无法读取，请换一张。' : 'Could not read this image. Try another.');
        } finally {
            setReading(false);
        }
    };
    return (
        <div className="id-upload">
            <input
                hidden
                type="file"
                ref={file}
                accept="image/png,image/jpeg,image/webp,image/gif"
                data-profile-avatar-input={personal || undefined}
                onChange={(e) => {
                    const image = e.target.files?.[0];
                    e.target.value = '';
                    if (image) void read(image);
                }}
            />
            <Button
                type="button"
                loading={reading}
                disabled={disabled}
                leftIcon={<ImagePlus size={15} />}
                onClick={() => file.current?.click()}
            >
                {zh ? '选择图片' : 'Choose image'}
            </Button>
            <small>PNG · JPG · GIF · WebP ≤ 4 MB</small>
            {error && (
                <div className="id-error" role="alert">
                    {error}
                </div>
            )}
        </div>
    );
}

export function CopyValue({
    value,
    label,
    children,
    zh,
}: {
    value: string;
    label: string;
    children?: ReactNode;
    zh: boolean;
}) {
    const [status, setStatus] = useState<'ok' | 'manual' | null>(null);
    useEffect(() => {
        setStatus(null);
    }, [value]);
    useEffect(() => {
        if (status !== 'ok') return;
        const timeout = setTimeout(() => setStatus(null), 1500);
        return () => clearTimeout(timeout);
    }, [status]);
    const done = status === 'ok';
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setStatus('ok');
        } catch {
            setStatus('manual');
        }
    };
    return (
        <div className="id-copy">
            <button
                type="button"
                className="id-ghost"
                title={label}
                aria-live="polite"
                aria-label={done ? (zh ? '已复制' : 'Copied') : label}
                onClick={() => void copy()}
            >
                {done ? <Check className="id-tick" size={16} /> : <Copy size={16} />}
                {children && <span>{done ? (zh ? '已复制' : 'Copied') : children}</span>}
            </button>
            {status === 'manual' && (
                <label className="id-manual">
                    <span role="status">
                        {zh ? '未能复制，请手动选中并复制。' : 'Clipboard unavailable. Copy manually.'}
                    </span>
                    <input
                        readOnly
                        value={value}
                        autoFocus
                        onClick={(e) => e.currentTarget.select()}
                        onFocus={(e) => e.currentTarget.select()}
                    />
                    <Button size="sm" type="button" onClick={() => setStatus(null)}>
                        {zh ? '完成' : 'Done'}
                    </Button>
                </label>
            )}
        </div>
    );
}
