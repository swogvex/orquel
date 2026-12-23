import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import i18n from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
import { resources } from '@orquel/i18n';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@orquel/tokens/tokens.css';
import '@orquel/ui/obi.css';
import './styles.css';
import { App } from './App';
import { DetachedWindow, detachedId } from './DetachedWindow';
import { applySettings } from './apply-settings';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

const detached = detachedId(location.hash);
// Tray › quick conversation: the same one-chat window, starting a new conversation.
const quick = location.hash === '#quick';

// Settings arrive before the first paint so theme, text size and language never flash.
void window.orquel.settings.get().then(async (settings) => {
  applySettings(settings);
  await i18n
    .use(ICU)
    .use(initReactI18next)
    .init({ resources, lng: settings.language, fallbackLng: 'en' });
  createRoot(root).render(
    <StrictMode>
      {detached || quick ? (
        <DetachedWindow initial={settings} id={detached} />
      ) : (
        <App initial={settings} />
      )}
    </StrictMode>,
  );
});
