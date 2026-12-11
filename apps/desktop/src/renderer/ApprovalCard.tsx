import { visibleText } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The yes the model waits for. Focus lands on the card, never on "allow", so Enter cannot approve by
 * accident; "always" is offered only where a rule may let it run free (read, write).
 */
const previewLabel = (action: string) =>
  action === 'type_text'
    ? 'approval.typed'
    : action === 'mcp_tool'
      ? 'approval.arguments'
      : 'approval.preview';

export function ApprovalCard({
  approvalId,
  action,
  path,
  category,
  canAlways,
  rule,
  preview,
  projectName,
  focus = true,
  children,
}: {
  approvalId: string;
  action: string;
  path: string;
  category: string;
  /** "Always": a project rule (read, write) or the command joining the allow list. */
  canAlways: boolean;
  rule: string;
  preview: string | null;
  projectName: string | null;
  /** Takes focus when it appears (one card at a time: the inbox gives it to the first only). */
  focus?: boolean;
  /** Who asks and where (the inbox says it; in a chat it is plain). */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const card = useRef<HTMLElement>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // Never taken from a box the person is typing in (another panel's composer, a search).
  useEffect(() => {
    if (
      focus &&
      !document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')
    )
      card.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it appears
  }, []);
  const answer = (a: 'once' | 'always' | 'deny') => {
    setSending(true);
    setFailed(false);
    window.orquel.approvals.answer(approvalId, a).then(
      () => undefined,
      () => {
        setSending(false);
        setFailed(true);
      },
    );
  };
  return (
    <section ref={card} className="approval-card" tabIndex={-1} aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="attention">
        {t('approval.title', { action: t(`tool.name.${action}`), path: visibleText(path) || '.' })}
      </p>
      {children}
      {category === 'execute' && <p className="attention small">{t('approval.commandNote')}</p>}
      <p className="mute small">
        {t(`approval.rule.${rule}`, { defaultValue: t('approval.rule.mode') })}
      </p>
      {preview !== null && (
        // Text typed into a page and an MCP tool's arguments show at once: they are the whole action.
        <details
          className="approval-preview"
          open={action === 'type_text' || action === 'mcp_tool'}
        >
          <summary className="mute small">{t(previewLabel(action))}</summary>
          <pre tabIndex={0} aria-label={t(previewLabel(action))}>
            {preview}
          </pre>
        </details>
      )}
      <div className="approval-actions">
        <button
          type="button"
          className="button button-small"
          disabled={sending}
          onClick={() => answer('deny')}
        >
          {t('approval.deny')}
        </button>
        {canAlways && (
          <button
            type="button"
            className="button button-small"
            disabled={sending}
            onClick={() => answer('always')}
          >
            {category === 'execute'
              ? t('approval.alwaysCommand')
              : t('approval.always', { project: projectName ?? t('approval.thisProject') })}
          </button>
        )}
        <button
          type="button"
          className="button button-small button-primary"
          disabled={sending}
          onClick={() => answer('once')}
        >
          {t('approval.once')}
        </button>
      </div>
      <p role="status" className="danger small">
        {failed ? t('approval.failed') : ''}
      </p>
    </section>
  );
}
