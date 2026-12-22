/** Settings › updates, as main sees it. */
export type Updates = {
  version: string;
  /**
   * `off`: this build cannot update itself. `untrusted`: a version was found without the owner's
   * signature, so nothing was installed. `closing`: the app is about to close and install.
   */
  state:
    | 'off'
    | 'idle'
    | 'checking'
    | 'current'
    | 'downloading'
    | 'ready'
    | 'closing'
    | 'unreachable'
    | 'untrusted';
  /** The newer version, once its signature was checked. */
  next: { version: string; notes: { en: string; es: string } } | null;
  percent: number;
  /** Last answer from GitHub since Orquel started (ms), or null. */
  checkedAt: number | null;
  /** The person asked to install it when Orquel closes. */
  onQuit: boolean;
};

/** `busy`: tasks or answers are running, so it did not close. */
export type InstallResult = 'ok' | 'busy';
