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
      // Free mode: this needs a licence (access.ts).
      | 'licence'
      // Import: a file over the size limit, or one that is not a ChatGPT or Claude export.
      | 'too-big'
      | 'bad-export'
      // Coordinator: its answer did not read as a plan.
      | 'bad-plan'
      // Projects: a folder that is not one, or too broad or protected (a drive, Windows, a profile…);
      // one inside or around a project already added; the cap on projects reached.
      | 'bad-folder'
      | 'overlap'
      | 'too-many'
      // Agent files: a path that leaves its project (or a project folder swapped for a link), a
      // file over the size cap, a file that is not text, or a folder where a file was expected.
      | 'outside'
      | 'too-big-file'
      | 'binary'
      | 'not-a-file'
      | 'not-a-folder'
      // Agent browser: an address on this PC or its network, no tab yet, the user holds the tab,
      // the page did not answer in time.
      | 'blocked-address'
      | 'no-tab'
      | 'user-control'
      // The element turned into something else after it was checked; a secret or read-only field.
      | 'changed'
      | 'secret'
      | 'not-editable'
      | 'timeout'
      // Skills: a SKILL.md that cannot be used, a name already used at that place, an address that
      // is not a GitHub repository, a source without any SKILL.md.
      | 'bad-skill'
      | 'duplicate'
      | 'bad-url'
      | 'no-skill',
  ) {
    super(code);
  }
}
