import { useTranslation } from '@/i18n/useTranslation';
import { useProfile } from '@/sync/storage';
import { IdentityEditor } from '@/screens/profile/IdentityEditor';
import { SettingsPage, SettingsHeader } from './SettingsLayout';

export function ProfileSettings() {
    const { lang, t } = useTranslation();
    const { id } = useProfile();
    return (
        <SettingsPage>
            <SettingsHeader title={t('settingsProfile.title')} subtitle={t('settingsProfile.subtitle')} />
            <IdentityEditor key={id} zh={lang.toLowerCase().startsWith('zh')} />
        </SettingsPage>
    );
}
