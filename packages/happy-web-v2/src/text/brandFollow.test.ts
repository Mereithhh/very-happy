/**
 * B-637: on a white-labelled relay (B-624 `BRAND_NAME`) every string `t()`
 * returns names the operator's product, so copy such as the first-machine
 * intro or test notifications never say "Very Happy".
 */
import { describe, it, expect } from 'vitest';

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
(globalThis as any).__HAPPY_CONFIG__ = { brand: { name: 'Acme Vibe' } };

const { t, setLanguage } = await import('./index');

describe('B-637 t() follows the brand', () => {
  it('renames the product in plain strings and in parametrised strings', async () => {
    await setLanguage('en');
    expect(t('onboarding.intro')).toBe('Acme Vibe runs tasks on your computer. Paste this command into its terminal, then choose New session. You can continue on your phone.');
    expect(t('notifications.testPushTitle')).toBe('Acme Vibe · Test notification');
    expect(t('onboarding.intro')).not.toContain('very happy');
  });

  it('applies to translations too', async () => {
    await setLanguage('zh-Hans');
    expect(t('onboarding.intro')).toBe('Acme Vibe 在你的电脑上执行任务。把命令粘贴到电脑终端，连接后点“新建会话”，手机也能接着聊。');
    await setLanguage('en');
  });
});
