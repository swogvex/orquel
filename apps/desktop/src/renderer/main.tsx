import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { pickLanguage, resources } from '@orquel/i18n';
import '@orquel/tokens/tokens.css';
import './styles.css';
import { App } from './App';

const lng = pickLanguage(navigator.language);
document.documentElement.lang = lng;
void i18n.use(initReactI18next).init({ resources, lng, fallbackLng: 'en' });

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
