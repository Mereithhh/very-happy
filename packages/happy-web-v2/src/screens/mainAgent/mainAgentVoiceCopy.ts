/** B-993: copy for hold-to-talk in the main agent composer (zh / en, mainAgentCopy pattern). */

export interface MainAgentVoiceCopy {
    holdToTalk: string;
    recording: string;
    transcribing: string;
    micDenied: string;
    micUnavailable: string;
    failed: string;
    empty: string;
}

const zh: MainAgentVoiceCopy = {
    holdToTalk: '按住说话，松开后文字填进输入框',
    recording: '正在听，松开结束',
    transcribing: '识别中…',
    micDenied: '麦克风权限被拒绝。在浏览器的网站设置里允许麦克风后再试。',
    micUnavailable: '麦克风不可用，检查设备或浏览器权限。',
    failed: '没识别出来，再试一次或直接打字。',
    empty: '没听清，再说一次。',
};

const en: MainAgentVoiceCopy = {
    holdToTalk: 'Hold to talk; the text goes into the box when you let go',
    recording: 'Listening, let go to stop',
    transcribing: 'Transcribing…',
    micDenied: 'Microphone access was denied. Allow it in the browser’s site settings and try again.',
    micUnavailable: 'Microphone unavailable. Check the device or browser permissions.',
    failed: 'Could not transcribe that. Try again or type instead.',
    empty: 'Didn’t catch that. Try again.',
};

export function mainAgentVoiceCopy(lang: string): MainAgentVoiceCopy {
    return lang.startsWith('zh') ? zh : en;
}
