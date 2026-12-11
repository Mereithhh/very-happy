import { useState } from 'react';

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '👀', '✅', '🚀'] as const;

interface EmojiCategory {
    id: string;
    labelEn: string;
    labelZh: string;
    icon: string;
    emojis: readonly string[];
}

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
    {
        id: 'frequent',
        labelEn: 'Popular',
        labelZh: '常用',
        icon: '⭐',
        emojis: ['👍', '❤️', '😂', '😄', '🥹', '👏', '🙏', '🔥', '🚀', '✅', '👀', '🎉', '💯', '🤝', '💡', '⚡', '🤔', '😅', '👌', '🫡', '🥳', '❤️‍🔥', '💪', '✨'],
    },
    {
        id: 'faces',
        labelEn: 'Smileys',
        labelZh: '表情',
        icon: '😊',
        emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😋', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🥳', '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '🤔'],
    },
    {
        id: 'gestures',
        labelEn: 'Gestures',
        labelZh: '手势',
        icon: '👌',
        emojis: ['👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️', '🖖', '👋', '👏', '🙌', '🫶', '👐', '🤲', '🤝', '🙏', '✍️', '💪', '🫡'],
    },
    {
        id: 'work',
        labelEn: 'Dev & Work',
        labelZh: '办公研发',
        icon: '💻',
        emojis: ['💻', '🖥️', '🐛', '🔧', '🔨', '⚙️', '🧪', '📦', '🚀', '🚢', '📡', '🔒', '🔑', '📝', '📌', '📍', '📎', '📊', '📈', '📉', '✅', '❌', '⚠️', '❗', '❓', '🔔', '⏰', '🗓️', '🎯', '🏆', '☕', '🍵'],
    },
];

interface RoomEmojiPickerProps {
    zh: boolean;
    onSelect: (emoji: string) => void;
    compact?: boolean;
}

export function RoomEmojiPicker({ zh, onSelect, compact = false }: RoomEmojiPickerProps) {
    const [activeCat, setActiveCat] = useState<string>('frequent');
    const current = EMOJI_CATEGORIES.find((c) => c.id === activeCat) ?? EMOJI_CATEGORIES[0];

    return (
        <div
            className={`org-emoji-picker ${compact ? 'org-emoji-picker--compact' : ''}`}
            data-emoji-picker
            onClick={(e) => e.stopPropagation()}
        >
            <div className="org-emoji-tabs" role="tablist">
                {EMOJI_CATEGORIES.map((cat) => (
                    <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={cat.id === activeCat}
                        className={`org-emoji-tab ${cat.id === activeCat ? 'is-active' : ''}`}
                        onClick={() => setActiveCat(cat.id)}
                        title={zh ? cat.labelZh : cat.labelEn}
                    >
                        <span>{cat.icon}</span>
                        {!compact && <span className="org-emoji-tab-label">{zh ? cat.labelZh : cat.labelEn}</span>}
                    </button>
                ))}
            </div>
            <div className="org-emoji-grid">
                {current.emojis.map((emoji) => (
                    <button
                        key={emoji}
                        type="button"
                        className="org-emoji-btn"
                        data-emoji-choice={emoji}
                        onClick={() => onSelect(emoji)}
                    >
                        {emoji}
                    </button>
                ))}
            </div>
        </div>
    );
}
