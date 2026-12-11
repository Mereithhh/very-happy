import './providerLogo.css';

export type ModelProviderKind =
    | 'claude'
    | 'openai'
    | 'gemini'
    | 'agy'
    | 'deepseek'
    | 'kimi'
    | 'qwen'
    | 'pi'
    | 'default';

/**
 * B-1041: Deterministic provider resolver from model key, display name, or harness/flavor.
 * Recognizes official models plus gateway-prefixed custom models (e.g. `gw/opus`, `openrouter/deepseek-...`).
 */
export function resolveModelProvider(input: {
    model?: string | null;
    label?: string | null;
    harness?: string | null;
    flavor?: string | null;
}): ModelProviderKind {
    const combined = `${input.model ?? ''} ${input.label ?? ''}`.toLowerCase();
    const h = `${input.harness ?? ''} ${input.flavor ?? ''}`.toLowerCase();

    if (/\b(claude|opus|sonnet|haiku|fable|anthropic)\b|claude-/.test(combined)) return 'claude';
    if (/\b(gpt|codex|openai|o1|o3|o4)\b|gpt-/.test(combined)) return 'openai';
    if (/\b(antigravity|agy)\b/.test(combined)) return 'agy';
    if (/\b(gemini|neon|google)\b|gemini-/.test(combined)) return 'gemini';
    if (/\bdeepseek\b|deepseek-/.test(combined)) return 'deepseek';
    if (/\b(kimi|moonshot)\b|kimi-/.test(combined)) return 'kimi';
    if (/\b(qwen|qwq|tongyi)\b|qwen-/.test(combined)) return 'qwen';

    if (/\b(claude|anthropic)\b/.test(h)) return 'claude';
    if (/\b(codex|openai)\b/.test(h)) return 'openai';
    if (/\b(agy|antigravity)\b/.test(h)) return 'agy';
    if (/\b(gemini)\b/.test(h)) return 'gemini';
    if (/\b(deepseek|dsh)\b/.test(h)) return 'deepseek';
    if (/\b(pi|acp)\b/.test(h)) return 'pi';

    return 'default';
}

/** Deterministic 0..5 soft-hue index for Feishu/Linear-style human & agent avatars. */
export function avatarHueIndex(seed: string): number {
    let h = 0;
    for (let i = 0; i < seed.length; i++) {
        h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % 6;
}

export function ProviderLogo({
    provider,
    model,
    label,
    harness,
    flavor,
    size = 14,
    framed = false,
    className = '',
}: {
    provider?: ModelProviderKind;
    model?: string | null;
    label?: string | null;
    harness?: string | null;
    flavor?: string | null;
    size?: number;
    framed?: boolean;
    className?: string;
}) {
    const kind = provider ?? resolveModelProvider({ model, label, harness, flavor });
    const cls = `vh-provider-logo vh-provider-logo--${kind}${framed ? ' is-framed' : ''}${className ? ` ${className}` : ''}`;

    const glyph = (() => {
        switch (kind) {
            case 'claude':
                // Anthropic/Claude 8-ray starburst mark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M8 1.4v4.4m0 4.4v4.4M1.4 8h4.4m4.4 0h4.4M3.3 3.3l3.1 3.1m3.2 3.2 3.1 3.1M12.7 3.3 9.6 6.4M6.4 9.6l-3.1 3.1"
                            stroke="currentColor"
                            strokeWidth="1.65"
                            strokeLinecap="round"
                        />
                    </svg>
                );
            case 'openai':
                // OpenAI / Codex geometric hex-knot mark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M8 1.7a3.2 3.2 0 0 1 2.9 1.8 3.2 3.2 0 0 1 2.7 4.4A3.2 3.2 0 0 1 11 13.6a3.2 3.2 0 0 1-5.9.7A3.2 3.2 0 0 1 2.4 9.9 3.2 3.2 0 0 1 5 4.2 3.2 3.2 0 0 1 8 1.7Z"
                            stroke="currentColor"
                            strokeWidth="1.45"
                            strokeLinejoin="round"
                        />
                        <circle cx="8" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.35" />
                    </svg>
                );
            case 'gemini':
                // Google Gemini 4-point diamond star
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true">
                        <path d="M8 1.2C8.8 5.1 10.9 7.2 14.8 8c-3.9.8-6 2.9-6.8 6.8-.8-3.9-2.9-6-6.8-6.8C5.1 7.2 7.2 5.1 8 1.2Z" />
                    </svg>
                );
            case 'agy':
                // Antigravity inverted delta orbit mark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M8 2.1 13.4 12.8H2.6L8 2.1Z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                        />
                        <circle cx="8" cy="9.2" r="1.4" fill="currentColor" />
                    </svg>
                );
            case 'deepseek':
                // DeepSeek wave-fin mark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M2.2 9.2c1.6-3.4 5-5.4 8.8-5-1.1 2.1-.6 4.4 1.8 5.5-2.1 1.7-5.5 2.4-8.4 1.3-1-.4-1.8-1-2.2-1.8Z"
                            stroke="currentColor"
                            strokeWidth="1.45"
                            strokeLinejoin="round"
                        />
                        <circle cx="8.6" cy="7.5" r="1" fill="currentColor" />
                    </svg>
                );
            case 'kimi':
                // Kimi crescent / orbital spark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M11.6 11.4A5.4 5.4 0 1 1 8.4 2.6a4.1 4.1 0 0 0 3.2 8.8Z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                        />
                    </svg>
                );
            case 'qwen':
                // Qwen geometric diamond prism
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M8 1.8 13.5 8 8 14.2 2.5 8 8 1.8Z"
                            stroke="currentColor"
                            strokeWidth="1.45"
                            strokeLinejoin="round"
                        />
                        <path d="M8 4.8 10.8 8 8 11.2 5.2 8 8 4.8Z" fill="currentColor" />
                    </svg>
                );
            case 'pi':
                // pi symbol mark
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <path
                            d="M2.8 4.6h10.4M5.8 4.6v7.1M10.4 4.6v5.7c0 1 .6 1.5 1.5 1.5"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </svg>
                );
            default:
                return (
                    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true">
                        <circle cx="8" cy="8" r="5.2" stroke="currentColor" strokeWidth="1.45" />
                        <circle cx="8" cy="8" r="1.8" fill="currentColor" />
                    </svg>
                );
        }
    })();

    return (
        <span className={cls} data-provider-logo={kind} aria-hidden="true">
            {glyph}
        </span>
    );
}
