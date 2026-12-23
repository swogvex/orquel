import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { markdown } from '@orquel/ui/markdown';
import { CopyButton } from './CopyButton';

/**
 * Markdown for answers and artifacts. Links always show their address, and open only where
 * `onLink` takes them.
 */
export const Markdown = memo(function Markdown({
  source,
  onLink,
}: {
  source: string;
  onLink?: ((url: string) => void) | undefined;
}) {
  return (
    <>
      {markdown(source, {
        code: (text, key) => <Code key={key} text={text} />,
        link: (url, children, key) => (
          <Link key={key} url={url} onLink={onLink}>
            {children}
            {url && url !== children && <span className="mute"> ({url})</span>}
          </Link>
        ),
      })}
    </>
  );
});

/** A web address the reader can open, as text where nothing opens it. */
function Link({
  url,
  onLink,
  children,
}: {
  url: string;
  onLink: ((url: string) => void) | undefined;
  children: ReactNode;
}) {
  if (!onLink || !/^https?:\/\//i.test(url)) return <span className="md-link">{children}</span>;
  return (
    <a
      className="md-link"
      href={url}
      title={url}
      onClick={(e) => {
        e.preventDefault();
        onLink(url);
      }}
    >
      {children}
    </a>
  );
}

function Code({ text }: { text: string }) {
  const { t } = useTranslation();
  return (
    <div className="md-code-box">
      <pre className="md-code" tabIndex={0}>
        <code>{text}</code>
      </pre>
      <CopyButton text={text} label={t('copy.code')} />
    </div>
  );
}
