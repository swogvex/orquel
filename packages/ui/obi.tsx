import type { ObiState } from './obi-state';

type Props = {
  state: ObiState;
  /** Rendered size in px. Under 32 px the small optical variant is used (thicker ring, bigger eyes). */
  size?: number;
  /**
   * Accessible name. Leave it out when visible text next to Obi already says the state (the usual
   * case): Obi is then decorative and hidden from screen readers.
   */
  label?: string;
  className?: string;
};

/**
 * The «o_» of the logo, alive. One SVG, no images, no JS animation: every state is a class and all
 * motion is CSS, so the global motion setting (data-motion) and prefers-reduced-motion stop it.
 * Colour comes from tokens (--live, --attention, --danger, --ink), so both themes work unchanged.
 */
export function Obi({ state, size = 24, label, className }: Props) {
  const classes = ['obi', `obi-${state}`];
  if (size < 32) classes.push('obi-small');
  if (className) classes.push(className);
  return (
    <svg
      viewBox="0 0 120 120"
      width={size}
      height={size}
      className={classes.join(' ')}
      focusable="false"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <g className="obi-body">
        <circle className="obi-ring" cx="60" cy="56" r="31" />
        <g className="obi-eyes">
          <g className="obi-eyes-open">
            <circle cx="50" cy="53" r="3.8" />
            <circle cx="70" cy="53" r="3.8" />
          </g>
          <g className="obi-eyes-happy">
            <path d="M46 54.5 Q50 49 54 54.5" />
            <path d="M66 54.5 Q70 49 74 54.5" />
          </g>
          <g className="obi-eyes-x">
            <path d="M47 50 L53 56 M53 50 L47 56" />
            <path d="M67 50 L73 56 M73 50 L67 56" />
          </g>
        </g>
        <rect className="obi-cursor" x="44" y="100" width="32" height="7" />
      </g>
    </svg>
  );
}
