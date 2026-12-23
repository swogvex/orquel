import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { content, formatSize, href, RELEASE, SITE_URL, type Lang } from '../lib/site';
import { CopyButton } from './CopyButton';
import { Demo } from './Demo';
import { Field } from './Field';
import { Flow } from './Flow';
import { Tour } from './Tour';

/** Provider · with an API key · through your own plan. Same list as the app's README. */
const PROVIDERS: [string, boolean, string | null][] = [
  ['anthropic', true, 'claude code'],
  ['openai', true, 'codex'],
  ['google gemini', true, 'antigravity'],
  ['moonshot kimi', true, 'kimi code'],
  ['github copilot', false, 'copilot cli'],
  ['openrouter', true, null],
  ['xai', true, null],
  ['deepseek', true, null],
  ['mistral', true, null],
  ['perplexity', true, null],
  ['alibaba qwen', true, null],
];
const LOCAL = ['ollama', 'lm studio'];

function Section({
  id,
  kicker,
  title,
  cursor,
  lead,
  children,
}: {
  id: string;
  kicker: string;
  title: string;
  cursor?: boolean;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="section" aria-labelledby={`${id}-title`}>
      <div className="wrap">
        <div className="section-head">
          <p className="kicker">{kicker}</p>
          <h2 id={`${id}-title`}>
            {/* A line may only break between phrases, never in the middle of one that fits. */}
            {title.split(/(?<=[.,]) /).map((phrase, i, all) => (
              <Fragment key={phrase}>
                {i > 0 && ' '}
                <span className="phrase">
                  {phrase}
                  {cursor && i === all.length - 1 && (
                    <span className="cursor live" aria-hidden="true">
                      _
                    </span>
                  )}
                </span>
              </Fragment>
            ))}
          </h2>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {children}
      </div>
    </section>
  );
}

export function Home({ lang }: { lang: Lang }) {
  const t = content[lang];
  const { install, providers, inside, trust, pricing } = t;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Orquel',
    description: t.meta.description,
    url: `${SITE_URL}${href(lang, '/')}`,
    inLanguage: lang,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Windows 10, Windows 11',
    softwareVersion: RELEASE.version,
    downloadUrl: RELEASE.url,
    offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD' },
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      <section className="hero">
        <Field />
        <div className="hero-word" aria-hidden="true" />
        <div className="hero-copy">
          <h1>{t.hero.title}</h1>
          <p className="lead">{t.hero.lead}</p>
          <Link className="button button-main button-big" href="#install">
            {t.hero.cta}
          </Link>
          <p className="hero-facts">{t.hero.facts}</p>
        </div>
      </section>

      <Section id="demo" kicker={t.demo.kicker} title={t.demo.title} cursor lead={t.demo.lead}>
        <Demo t={t.demo} />
      </Section>

      <Section id="install" kicker={install.kicker} title={install.title} lead={install.lead}>
        <div className="install">
          <div className="install-get">
            <dl className="leaders">
              {[
                [install.version, RELEASE.version],
                [install.size, formatSize(lang, RELEASE.bytes)],
                ...install.facts,
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <a className="button button-main button-big" href={RELEASE.url}>
              {install.button}
            </a>
            <p className="install-phone">{install.phone}</p>
          </div>
          <div className="install-check">
            <div className="note-box">
              <h3 className="attention">{install.warnTitle}</h3>
              <p>{install.warn}</p>
            </div>
            <h3>{install.checkTitle}</h3>
            <div className="code">
              <pre tabIndex={0}>
                <code>{RELEASE.command}</code>
              </pre>
              <CopyButton text={RELEASE.command} label={install.copyCommand} words={t.copy} />
            </div>
            <h3>{install.hash}</h3>
            <div className="code">
              <pre tabIndex={0}>
                <code>{RELEASE.sha256.toUpperCase()}</code>
              </pre>
              <CopyButton
                text={RELEASE.sha256.toUpperCase()}
                label={install.copyHash}
                words={t.copy}
              />
            </div>
            <Link className="more" href={href(lang, '/docs/install')}>
              {install.guide}
            </Link>
          </div>
        </div>
      </Section>

      <Section id="how" kicker={t.how.kicker} title={t.how.title} lead={t.how.lead}>
        <Flow t={t.how} />
      </Section>

      <Section
        id="providers"
        kicker={providers.kicker}
        title={providers.title}
        lead={providers.lead}
      >
        <div className="board">
          <table>
            <caption className="visually-hidden">{providers.caption}</caption>
            <thead>
              <tr>
                <th scope="col">{providers.name}</th>
                <th scope="col">{providers.key}</th>
                <th scope="col">{providers.plan}</th>
              </tr>
            </thead>
            <tbody>
              {PROVIDERS.map(([name, key, plan]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>
                    <Mark on={key} words={providers} />
                  </td>
                  <td>
                    <Mark on={!!plan} words={providers} />
                    {plan && <span className="board-app">{plan}</span>}
                  </td>
                </tr>
              ))}
              {LOCAL.map((name) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td colSpan={2}>
                    <span className="live" aria-hidden="true">
                      ✓
                    </span>{' '}
                    {providers.local}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mute">{providers.note}</p>
          <Link className="more" href={href(lang, '/docs/providers')}>
            {providers.more}
          </Link>
        </div>
      </Section>

      <Section id="inside" kicker={inside.kicker} title={inside.title} lead={inside.lead}>
        <Tour t={inside} />
        <div className="next">
          <h3>{inside.nextTitle}</h3>
          <dl>
            {inside.next.map(([name, text, when]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{text}</dd>
                <dd className={when === '1.x' ? 'live' : 'mute'}>{when}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="security" kicker={trust.kicker} title={trust.title} lead={trust.lead}>
        <dl className="trust">
          {trust.rows.map(([name, text]) => (
            <div key={name}>
              <dt>
                <span className="live" aria-hidden="true">
                  ✓
                </span>{' '}
                {name}
              </dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <Link className="more" href={href(lang, '/security')}>
          {trust.more}
        </Link>
      </Section>

      <Section id="pricing" kicker={pricing.kicker} title={pricing.title} lead={pricing.beta}>
        <div className="pricing">
          <div className="price">
            <p className="price-number">{pricing.price}</p>
            <p className="price-note">{pricing.priceNote}</p>
            <p className="mute">{pricing.later}</p>
            <Link className="button button-main button-big" href="#install">
              {pricing.cta}
            </Link>
            <p className="mute">{pricing.cost}</p>
          </div>
          <div className="plans">
            <p>{pricing.trial}</p>
            <table>
              <caption className="visually-hidden">{pricing.caption}</caption>
              <thead>
                <tr>
                  <th scope="col">{pricing.feature}</th>
                  <th scope="col">{pricing.free}</th>
                  <th scope="col">{pricing.licence}</th>
                </tr>
              </thead>
              <tbody>
                {pricing.rows.map(([name, free]) => (
                  <tr key={String(name)}>
                    <th scope="row">{name}</th>
                    <td>
                      <Mark
                        on={!!free}
                        words={{ yes: pricing.included, no: pricing.notIncluded }}
                      />
                    </td>
                    <td>
                      <Mark on words={{ yes: pricing.included, no: pricing.notIncluded }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <p className="support">
          <b>{pricing.supportTitle}.</b> {pricing.support}{' '}
          <a href="https://ko-fi.com/swogvex">{pricing.kofi}</a>
        </p>
      </Section>

      <Section id="faq" kicker={t.faq.kicker} title={t.faq.title}>
        <div className="faq">
          {t.faq.items.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </Section>
    </>
  );
}

function Mark({ on, words }: { on: boolean; words: { yes: string; no: string } }) {
  return (
    <>
      <span className={on ? 'live' : 'mute'} aria-hidden="true">
        {on ? '✓' : '—'}
      </span>
      <span className="visually-hidden">{on ? words.yes : words.no}</span>
    </>
  );
}
