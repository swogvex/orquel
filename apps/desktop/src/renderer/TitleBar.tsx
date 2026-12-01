import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Own 40 px title bar: brand, where you are, and window controls. The bar itself drags the window. */
export function TitleBar({ trail }: { trail: string[] }) {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => window.orquel.window.onMaximizedChange(setMaximized), []);

  return (
    <header className="titlebar">
      <span className="brand">
        <svg className="brand-icon" viewBox="0 0 16 16" role="img" aria-label="orquel">
          <rect x="0.3" y="0.3" width="15.4" height="15.4" rx="3" className="brand-icon-bg" />
          <circle cx="8" cy="6.8" r="3.3" className="brand-icon-o" />
          <rect x="4" y="12" width="8" height="2" className="brand-icon-bar" />
        </svg>
        <span aria-hidden="true">
          orquel<span className="brand-underscore">_</span>
        </span>
      </span>
      <p className="crumbs">
        {trail.map((part) => (
          <span key={part}>
            <span aria-hidden="true"> / </span>
            {part}
          </span>
        ))}
      </p>
      <div className="window-controls">
        <button
          type="button"
          className="caption"
          aria-label={t('window.minimize')}
          title={t('window.minimize')}
          onClick={() => window.orquel.window.minimize()}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5.5h10" />
          </svg>
        </button>
        <button
          type="button"
          className="caption"
          aria-label={t(maximized ? 'window.restore' : 'window.maximize')}
          title={t(maximized ? 'window.restore' : 'window.maximize')}
          onClick={() => window.orquel.window.toggleMaximize()}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? (
              <path d="M0.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2" />
            ) : (
              <path d="M0.5 0.5h9v9h-9z" />
            )}
          </svg>
        </button>
        <button
          type="button"
          className="caption caption-close"
          aria-label={t('window.close')}
          title={t('window.close')}
          onClick={() => window.orquel.window.close()}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
          </svg>
        </button>
      </div>
    </header>
  );
}
