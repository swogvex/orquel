import type { ProviderId } from '@orquel/ipc-contract';
import i18n from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Settings } from '../shared/settings';
import { applySettings, onSystemThemeChange } from './apply-settings';
import { ChatPanel, type Activity, type ChatAction } from './ChatPanel';
import { LicenceDialog } from './LicenceDialog';
import { ModelPalette, type ModelChoice } from './ModelPalette';
import { useAccounts } from './providers';
import { StatusBar } from './StatusBar';
import { TitleBar } from './TitleBar';
import { AppLock, useLocked } from './AppLock';

/** `#detached=<conversation id>`: this window shows one conversation of its own. */
export function detachedId(hash: string): string | null {
  return (
    /^#detached=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(hash)?.[1] ??
    null
  );
}

/**
 * A conversation in a window of its own: title bar, one chat, the model palette and the status bar.
 * Settings, providers and the connect dialog stay in the main window, which this one asks to open.
 * `id` null: the quick conversation from the tray, a new one with the model used last.
 */
export function DetachedWindow({ initial, id }: { initial: Settings; id: string | null }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(initial);
  const locked = useLocked(initial.lock);
  const [accounts] = useAccounts();
  const [conversationId, setConversationId] = useState<string | null>(id);
  const [draftKey, setDraftKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState<string | null>(null);
  // The model picked here, else the one the conversation last used (once its account has loaded).
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const [last, setLast] = useState<ModelChoice | null>(null);
  const [paletteRequest, setPaletteRequest] = useState(0);
  const [activity, setActivity] = useState<Partial<Record<ProviderId, Activity>>>({});
  const accountList = accounts.state === 'ok' ? accounts.data : [];
  const usable = (c: ModelChoice | null) =>
    c && accountList.some((a) => a.id === c.accountId) ? c : null;
  const choice = usable(picked) ?? usable(last);

  useEffect(() => window.orquel.settings.onChange(setSettings), []);
  useEffect(() => {
    if (id) return;
    let alive = true;
    window.orquel.conversations
      .list({ view: 'active', query: '', limit: 50 })
      .then(async (list) => {
        // Pinned ones come first in the list: the latest is the most recently updated.
        const latest = list.items.reduce<(typeof list.items)[number] | undefined>(
          (a, b) => (a && a.updatedAt >= b.updatedAt ? a : b),
          undefined,
        );
        const c = latest ? (await window.orquel.conversations.get(latest.id)).choice : null;
        if (alive && c)
          setLast({ accountId: c.accountId, model: c.model, name: c.modelName, effort: c.effort });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => {
    applySettings(settings);
    void i18n.changeLanguage(settings.language);
    return onSystemThemeChange(() => applySettings(settings));
  }, [settings]);
  useEffect(() => {
    document.title = title ?? 'orquel';
  }, [title]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteRequest((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onAction = (action: ChatAction) => {
    if (action === 'pickModel') setPaletteRequest((n) => n + 1);
    // Compare, settings, providers and connect live in the main window.
    else void window.orquel.window.toMain({ type: 'action', action });
  };
  const back = () => {
    if (conversationId) void window.orquel.window.toMain({ type: 'attach', conversationId });
    else window.orquel.window.close();
  };

  return (
    <>
      {locked && <AppLock minutes={settings.lockMinutes} />}
      <div className="shell shell-detached" inert={locked} data-locked={locked || undefined}>
        <TitleBar
          trail={[title ?? t(id ? 'chat.newConversation' : 'quick.title')]}
          tools={
            <div className="titlebar-tools">
              <button
                type="button"
                className="title-tool"
                title={t('detached.backHint')}
                onClick={back}
              >
                {t('detached.back')}
              </button>
            </div>
          }
        />
        <main className="main" aria-label={title ?? t('chat.newConversation')}>
          <div className="workspace workspace-single">
            <div className="panels">
              <div className="panel">
                <ChatPanel
                  accounts={accountList}
                  choice={choice}
                  conversationId={conversationId}
                  draftKey={draftKey}
                  title={title}
                  onAction={onAction}
                  onArtifact={(ref) =>
                    void window.orquel.window.toMain({ type: 'artifact', ...ref })
                  }
                  onActivity={(provider, a) =>
                    setActivity((all) => {
                      const others = Object.entries(all).filter(([p]) => p !== provider);
                      return Object.fromEntries(a ? [...others, [provider, a]] : others);
                    })
                  }
                  onConversation={(next) => {
                    setConversationId(next);
                    if (next === null) {
                      setDraftKey(crypto.randomUUID());
                      setTitle(null);
                    }
                  }}
                  onChoice={(c) =>
                    setLast(
                      c && {
                        accountId: c.accountId,
                        model: c.model,
                        name: c.modelName,
                        effort: c.effort,
                      },
                    )
                  }
                  onTitle={setTitle}
                  onSaved={() => undefined}
                  onLive={() => undefined}
                />
              </div>
            </div>
          </div>
        </main>
        <StatusBar
          accounts={accountList}
          activity={activity}
          onOpen={() => onAction('providers')}
        />
        <LicenceDialog
          onKey={() => void window.orquel.window.toMain({ type: 'action', action: 'licence' })}
        />
        <ModelPalette
          openRequest={paletteRequest}
          accounts={accountList}
          current={choice}
          onChoose={setPicked}
        />
      </div>
    </>
  );
}
