/** Icon and wordmark. The name is text, so it scales and can be read aloud. */
export function Logo() {
  return (
    <span className="logo" translate="no">
      <svg width="22" height="22" viewBox="0 0 16 16" aria-hidden="true">
        <rect className="logo-tile" x=".3" y=".3" width="15.4" height="15.4" rx="3" />
        <circle className="logo-ring" cx="8" cy="6.8" r="3.3" />
        <rect className="logo-bar" x="4" y="12" width="8" height="2" />
      </svg>
      <span>
        orquel<span className="live">_</span>
      </span>
    </span>
  );
}
