import { Obi } from '@orquel/ui/obi';
import type { Content } from '../lib/site';
import { Logo } from './Logo';

/** Height of a row, the same as --flow-row in site.css: the wires meet the middle of each box. */
const ROW = 68;
const WIDTH = 84;
const MIDDLE = ROW * 2.5;
const at = (row: number) => ROW * (row + 0.5);

const straight = (row: number) => `M0 ${at(row)}H${WIDTH}`;
const join = (row: number) => `M0 ${at(row)}H${WIDTH / 2}V${MIDDLE}H${WIDTH}`;
const split = (row: number) => `M0 ${MIDDLE}H${WIDTH / 2}V${at(row)}H${WIDTH}`;

const MODELS = [
  ['claude', 'claude', 'yourKey'],
  ['gpt', 'openai', 'yourKey'],
  ['gemini', 'gemini', 'yourKey'],
  ['deepseek', 'other', 'key'],
  ['ollama', 'other', 'local'],
] as const;

/** Lines between two columns, with a signal travelling along each one. */
function Wires({
  path,
  zone,
  tints,
}: {
  path: (row: number) => string;
  zone: string;
  tints?: boolean;
}) {
  return (
    <svg
      className={`wires ${zone}`}
      width={WIDTH}
      height={ROW * 5}
      viewBox={`0 0 ${WIDTH} ${ROW * 5}`}
      aria-hidden="true"
    >
      {MODELS.map(([name], row) => (
        <path key={name} className="wire" d={path(row)} />
      ))}
      {MODELS.map(([name, tint], row) => (
        <path
          key={name}
          className="signal"
          d={path(row)}
          pathLength={100}
          style={{
            animationDelay: `${row * -0.73}s`,
            ...(tints && { stroke: `var(--tint-${tint})` }),
          }}
        />
      ))}
    </svg>
  );
}

/**
 * How a request travels: models → their own queue in orquel → the permission gate → your PC → the log.
 * Choosing a step lights its zone. Radio buttons and CSS only, so it works before any script loads.
 */
export function Flow({ t }: { t: Content['how'] }) {
  return (
    <div className="flow">
      <div className="flow-map" role="img" aria-label={t.diagram}>
        <div className="flow-col zone-1">
          <p className="flow-head">{t.models}</p>
          <ul className="flow-models">
            {MODELS.map(([name, tint, access]) => (
              <li key={name} className="node">
                <b style={{ color: `var(--tint-${tint})` }}>{name}</b>
                <span>{t[access]}</span>
              </li>
            ))}
          </ul>
        </div>
        <Wires path={straight} zone="zone-1" tints />
        <div className="flow-col zone-2">
          <p className="flow-head">
            <Logo />
          </p>
          <div className="hub">
            <ul>
              {MODELS.map(([name, tint], row) => (
                <li key={name}>
                  <span>{t.queue}</span>
                  <span className="slots" style={{ color: `var(--tint-${tint})` }}>
                    {[0, 1, 2].map((slot) => (
                      <i key={slot} style={{ animationDelay: `${row * -0.73 + slot * 0.4}s` }} />
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <p className="flow-foot">
            <b>{t.coordinator}</b>
            <span>{t.coordinatorHint}</span>
          </p>
        </div>
        <Wires path={join} zone="zone-3" />
        <div className="flow-col zone-3">
          <p className="flow-head attention">{t.gate}</p>
          <div className="gate">
            <Obi state="approval" size={72} />
            <p>{t.gateHint}</p>
          </div>
          <p className="flow-foot">
            <b>Ctrl Shift P</b>
            <span>{t.pause}</span>
          </p>
        </div>
        <Wires path={split} zone="zone-4" />
        <div className="flow-col zone-4">
          <p className="flow-head">{t.pc}</p>
          <ul className="flow-actions">
            {t.actions.map(([what, rule, kind]) => (
              <li key={what} className="node">
                <b>{what}</b>
                <span className={kind === 'free' ? 'live' : 'attention'}>{rule}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="flow-log zone-4">{t.log}</p>
      </div>
      <fieldset className="flow-steps">
        <legend className="visually-hidden">{t.lead}</legend>
        {t.steps.map(([title, text], i) => (
          <label key={title}>
            <input type="radio" name="flow-step" value={i + 1} defaultChecked={i === 0} />
            <b>
              {i + 1} · {title}
            </b>
            <span>{text}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
