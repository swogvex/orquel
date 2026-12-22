/** Licence facts the page may see (main checks the key; see main/licence.ts). */
export type LicenceKind = 'personal' | 'gift';

export type LicenceStatus =
  | { state: 'none' }
  | {
      state: 'active' | 'expired';
      kind: LicenceKind;
      id: string;
      /** The key with its middle hidden, e.g. ORQL-040H-…-EZ70. */
      masked: string;
      issued: string;
      expires: string | null;
    };

export type About = {
  version: string;
  /** False until the owner has made the signing key: no key can be activated yet. */
  ready: boolean;
  licence: LicenceStatus;
};

export type ActivateResult =
  { ok: true; licence: LicenceStatus } | { ok: false; error: 'invalid' | 'expired' | 'notReady' };
