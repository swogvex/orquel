/** Error with a stable code that may cross the process boundary (no paths, no details). */
export class CoreError extends Error {
  constructor(
    readonly code:
      | 'not-ready'
      | 'not-found'
      | 'damaged'
      | 'newer-version'
      | 'too-soon'
      | 'busy'
      | 'failed'
      // Import: a file over the size limit, or one that is not a ChatGPT or Claude export.
      | 'too-big'
      | 'bad-export'
      // Coordinator: its answer did not read as a plan.
      | 'bad-plan'
      // Projects: a folder that is not one, or too broad or protected (a drive, Windows, a profile…);
      // one inside or around a project already added; the cap on projects reached.
      | 'bad-folder'
      | 'overlap'
      | 'too-many',
  ) {
    super(code);
  }
}
