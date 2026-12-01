/** Error with a stable code that may cross the process boundary (no paths, no details). */
export class CoreError extends Error {
  constructor(
    readonly code:
      'not-ready' | 'not-found' | 'damaged' | 'newer-version' | 'too-soon' | 'busy' | 'failed',
  ) {
    super(code);
  }
}
