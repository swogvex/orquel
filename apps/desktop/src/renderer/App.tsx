import { useTranslation } from 'react-i18next';

export function App() {
  const { t } = useTranslation();
  return (
    <main className="empty">
      <h1 className="wordmark" aria-label="orquel">
        orquel<span aria-hidden="true">_</span>
      </h1>
      <p>{t('shell.empty')}</p>
    </main>
  );
}
