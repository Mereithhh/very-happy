import type { BrowserFamily } from '@slopus/happy-wire';

export const browserFamilies: { value: BrowserFamily; label: string }[] = [
    { value: 'chrome', label: 'Chrome' }, { value: 'edge', label: 'Edge' }, { value: 'brave', label: 'Brave' },
    { value: 'vivaldi', label: 'Vivaldi' }, { value: 'opera', label: 'Opera' },
];
