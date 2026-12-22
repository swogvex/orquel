import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { onLicenceAsked } from './access';
import { ConfirmDialog } from './ConfirmDialog';

/** Free mode: says what needs a licence and leads to the key. Only ever after a click on it. */
export function LicenceDialog({ onKey }: { onKey: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  useEffect(() => onLicenceAsked(() => setOpen(true)), []);
  return (
    <ConfirmDialog
      open={open}
      title={t('licence.title')}
      confirmLabel={t('licence.enterKey')}
      onConfirm={async () => {
        setOpen(false);
        onKey();
      }}
      onClose={() => setOpen(false)}
    >
      <p>{t('licence.free')}</p>
      <p>{t('licence.needs')}</p>
      <p className="mute">{t('licence.kept')}</p>
    </ConfirmDialog>
  );
}
