/**
 * DEV-only harness for B-993: route `/dev/main-agent-voice` renders the main
 * agent page (seeded like `/dev/device/main-agent#main-agent`) inside a local
 * AuthProvider with a placeholder token, so hold-to-talk can run end to end in
 * a real browser with a fake microphone (`--use-fake-device-for-media-stream`)
 * and a stubbed `/v1/voice/transcribe`. `window.__maSent` counts sends: voice
 * must leave it at 0. Local example data only.
 */
import { useState } from 'react';
import { AuthProvider } from '@/auth/AuthContext';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { useMainAgentState } from '@/assistant/useMainAgent';
import { MainAgentPanel } from '@/screens/mainAgent/MainAgentPanel';
import { seedMainAgentScene } from './mainAgentSeed';

function seed() {
    seedMainAgentScene('#main-agent');
    storage.setState({ isDataReady: true });
    const w = window as unknown as { __maSent: string[] };
    w.__maSent = [];
    sync.sendMessage = (async (_id: string, text: string) => { w.__maSent.push(text); }) as typeof sync.sendMessage;
}

function Page() {
    const state = useMainAgentState();
    return <div className="ma-page"><MainAgentPanel state={state} variant="page" onClose={() => {}} /></div>;
}

export function MainAgentVoiceHarness() {
    useState(seed);
    return <AuthProvider initialCredentials={{ token: 'dev-harness-token', secret: '' }}><Page /></AuthProvider>;
}
