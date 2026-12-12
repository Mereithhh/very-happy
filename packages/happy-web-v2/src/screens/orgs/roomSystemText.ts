import type { OrgRoomMessageView } from '@slopus/happy-wire';

// Stored notices predate localized event data. Only localize the server's
// known system templates. Never parse member / Bot messages or split names.
export function roomSystemText(message: Pick<OrgRoomMessageView, 'body' | 'senderKind'>, zh: boolean) {
    const { body } = message;
    if (!zh || message.senderKind !== 'system' || /[\r\n]/.test(body)) return body;
    const parts = body.split(' invited ');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return body;
    const suffix = ' created the room and';
    if (parts[0].endsWith(suffix)) return parts[0].slice(0, -suffix.length) + ' 创建了群聊，邀请了 ' + parts[1];
    return parts[0] + ' 邀请了 ' + parts[1];
}
