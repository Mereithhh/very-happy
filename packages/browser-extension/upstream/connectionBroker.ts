/**
 * Copyright (c) Microsoft Corporation.
 * Modified by Very Happy for explicit, revocable tab authorization.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
// Modified by Very Happy to enforce site preferences on shared tabs.


import { rules, setRule, site } from '../ui/sites.js';
import { Channel } from './channel';
import { ClientSession } from './clientSession';
import { ProtocolV2Channel } from './protocolV2';

import type { ChromeListeners } from './chromeListeners';
import type { TabGroupManager } from './tabGroupManager';
import type { TabPicker } from './tabPicker';
import type { TabRegistry } from './tabRegistry';
import type { Selection, SessionOptions, SessionStatus } from './types';

const KEEPALIVE_INTERVAL_MS = 20_000;

export class ConnectionBroker {
  private _registry: TabRegistry;
  private _groups: TabGroupManager;
  private _picker: TabPicker;
  private _listeners: ChromeListeners;
  private _relayUrls = new Map<number, string>();
  private _sessions = new Map<number, ClientSession>();
  private _lastSessionId = 0;
  private _keepaliveTimer: ReturnType<typeof setInterval> | undefined;

  constructor(registry: TabRegistry, groups: TabGroupManager, picker: TabPicker, listeners: ChromeListeners) {
    this._registry = registry;
    this._groups = groups;
    this._picker = picker;
    this._listeners = listeners;
    listeners.add(chrome.tabs.onRemoved, tabId => {
      const relayUrl = this._relayUrls.get(tabId);
      this._relayUrls.delete(tabId);
      this._didChangeActivity();
      if (relayUrl)
        void this._reject(relayUrl, 'User closed the connect page');
    });
  }

  // The relay waits for the extension, and a connection that closes at once tells it to stop.
  private async _reject(relayUrl: string, reason: string): Promise<void> {
    const channel = await Channel.open(relayUrl).catch(() => undefined);
    channel?.close(reason);
  }

  async request(connectTabId: number, relayUrl: string): Promise<void> {
    if (!/^ws:\/\/127\.0\.0\.1:\d{1,5}\/browser\/[a-f0-9]{64}$/.test(relayUrl))
      throw new Error('Expected a local Very Happy approval request');
    this._relayUrls.set(connectTabId, relayUrl);
    this._didChangeActivity();
    // Chrome can open the connect page inside the group of a client.
    await this._registry.reserve(connectTabId);
    await this._groups.ungroup(connectTabId);
  }

  async connect(connectTabId: number, options: SessionOptions, selection: Selection): Promise<void> {
    const relayUrl = this._relayUrls.get(connectTabId);
    if (!relayUrl)
      throw new Error('Pending client connection closed');
    this._relayUrls.delete(connectTabId);
    this._registry.unreserve(connectTabId);

    if (options.pairedDevice) {
      // A paired launch owns only a fresh blank tab. Never apply a selection
      // from a previous chat, even if an outdated page supplies one.
      selection = { tabIds: [] };
      if ((await chrome.storage.local.get('pairedDevice')).pairedDevice !== options.pairedDevice)
        throw new Error('Pairing removed');
    }
    const channel = await Channel.open(relayUrl).catch(error => {
      this._didChangeActivity();
      throw error;
    });
    // A version 3 client speaks CDP. For a version 2 client, a layer changes its chrome.* protocol into CDP.
    const session = new ClientSession(options.protocolVersion === 2 ? new ProtocolV2Channel(channel) : channel, this._registry, options);
    const sessionId = ++this._lastSessionId;
    this._sessions.set(sessionId, session);
    this._didChangeActivity();
    const selected = new Set<string>();
    for (const id of selection.tabIds ?? []) {
      const origin = site(selection.approvedUrls?.[id]);
      if (origin) selected.add(origin);
    }
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      if (options.pairedDevice && (await chrome.storage.local.get('pairedDevice')).pairedDevice !== options.pairedDevice) {
        session.close('Pairing removed');
        return;
      }
      const prefs = await rules();
      if (channel.closed || revision !== current) return;
      const permitted = new Set(selected);
      for (const [origin, mode] of prefs) {
        if (mode === 'block') permitted.delete(origin);
        else permitted.add(origin);
      }
      session.updateAccess(permitted);
    };
    const changed = () => void refresh().catch(() => session.close('Site preferences unavailable'));
    chrome.storage.local.onChanged.addListener(changed);
    session.onClose = () => {
      chrome.storage.local.onChanged.removeListener(changed);
      this._sessions.delete(sessionId);
      void chrome.runtime.sendMessage({ type: 'sessionsChanged' }).catch(() => {});
      this._didChangeActivity();
      const tabIds = session.closesTabs ? this._registry.tabIdsOf(session) : [];
      void this._registry.releaseAll(session);
      void this._groups.orphan(session);
      for (const tabId of tabIds)
        void chrome.tabs.remove(tabId).catch(() => {});
    };

    try {
      await refresh();
      if (channel.closed) throw new Error('Pairing removed');
      this._groups.register(session);
      const tabs = await this._picker.apply(selection, session, connectTabId);
      // The client can disconnect before it gets its tabs. The close handler then found no tabs to release.
      if (channel.closed) {
        await this._registry.releaseAll(session);
        throw new Error('Client disconnected');
      }
      if (selection.remember) {
        const prefs = await rules();
        for (const origin of selected) {
          if (!prefs.has(origin)) await setRule(origin, 'allow');
        }
      }
      session.didInitialize();
      // A connection that fails leaves the tabs that the user picked.
      session.closesTabs = options.closeTabsOnDisconnect;
      await this._show(tabs, connectTabId, options.background);
    } catch (error: any) {
      session.close(error.message);
      throw error;
    }
  }

  disconnect(sessionId: number): void {
    const session = this._sessions.get(sessionId);
    if (!session)
      return;
    // The user ends the session, so the tabs stay.
    session.closesTabs = false;
    session.close('User disconnected');
  }

  status(): SessionStatus[] {
    return [...this._sessions].map(([id, session]) => ({
      id,
      clientName: session.options.clientName,
      tabIds: this._registry.tabIdsOf(session),
    }));
  }

  private _didChangeActivity(): void {
    this._listeners.setEnabled(this._sessions.size > 0 || this._relayUrls.size > 0);
    // Chrome stops an idle service worker, and the sessions with it. A call of an extension API resets the idle timer.
    if (this._sessions.size && !this._keepaliveTimer) {
      this._keepaliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_INTERVAL_MS);
    } else if (!this._sessions.size) {
      clearInterval(this._keepaliveTimer);
      this._keepaliveTimer = undefined;
    }
  }

  private async _show(tabs: chrome.tabs.Tab[], connectTabId: number, background: boolean): Promise<void> {
    const [firstTab] = tabs;
    if (firstTab && !background) {
      await Promise.all([
        chrome.tabs.update(firstTab.id!, { active: true }),
        chrome.windows.update(firstTab.windowId, { focused: true }),
      ]).catch(() => {});
    }
    if (!tabs.some(tab => tab.id === connectTabId))
      await chrome.tabs.remove(connectTabId).catch(() => {});
  }
}
