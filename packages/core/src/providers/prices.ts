import { LOCAL_PROVIDERS, type ModelInfo, type ProviderId } from '@orquel/ipc-contract';
import table from './prices.json';
import { SNAPSHOT } from './registry';

/** [input, output] in USD per 1M tokens. */
type Rate = [number, number];
interface Entry {
  rate: Rate;
  /** Above this many input tokens in one request, `long` applies to all of its tokens. */
  over?: number;
  long?: Rate;
  /** DeepSeek: the rate outside the provider's peak hours. */
  offPeak?: Rate;
  /** Announced price changes, oldest first (`from` = YYYY-MM-DD, UTC). */
  changes?: { from: string; rate: Rate }[];
}
interface Provider {
  source: string;
  /** Peak windows as [startHour, endHour) UTC, Monday to Friday. */
  peakUtc?: [number, number][];
  models: Record<string, Rate | Entry>;
}

const PROVIDERS = table.providers as unknown as Partial<Record<ProviderId, Provider>>;
export const PRICES_CHECKED_AT = table.checkedAt;

function entryFor(
  provider: ProviderId,
  model: string,
): { entry: Entry; peakUtc?: [number, number][] } | null {
  const p = PROVIDERS[provider];
  // A dated snapshot (`claude-haiku-4-5-20251001`) costs what its alias costs.
  const raw = p?.models[model] ?? p?.models[model.replace(SNAPSHOT, '')];
  if (!p || !raw) return null;
  const entry = Array.isArray(raw) ? { rate: raw } : raw;
  return p.peakUtc ? { entry, peakUtc: p.peakUtc } : { entry };
}

function rateAt(
  entry: Entry,
  peakUtc: [number, number][] | undefined,
  input: number,
  at: Date,
): Rate {
  if (entry.over !== undefined && entry.long && input > entry.over) return entry.long;
  let rate = entry.rate;
  const day = at.toISOString().slice(0, 10);
  for (const change of entry.changes ?? []) if (day >= change.from) rate = change.rate;
  if (entry.offPeak && peakUtc) {
    const weekday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5;
    const hour = at.getUTCHours();
    // shortcut: Chinese public holidays (off-peak all day) are not known here, so they count as peak.
    const peak = weekday && peakUtc.some(([from, to]) => hour >= from && hour < to);
    if (!peak) rate = entry.offPeak;
  }
  return rate;
}

/**
 * The list price a model has now for a short request, for showing next to it. Local runtimes are
 * free; models the provider prices live (OpenRouter) keep that price; anything else is unknown.
 */
export function listPrice(
  provider: ProviderId,
  model: ModelInfo,
  at = new Date(),
): ModelInfo['price'] {
  if (provider === 'ollama' || provider === 'lmstudio') return { input: 0, output: 0 };
  const found = entryFor(provider, model.id);
  if (!found) return model.price;
  const [input, output] = rateAt(found.entry, found.peakUtc, 0, at);
  return { input, output };
}

/**
 * What one request cost in USD at list prices, or null when nobody states its price (a CLI's own
 * plan, a custom endpoint, a provider whose prices are not in the table). Cache discounts, batch and
 * taxes are not modelled: this is an estimate, labelled "local" wherever it is shown.
 */
export function costOf(
  provider: ProviderId,
  model: string,
  tokens: { input: number; output: number },
  live: ModelInfo['price'] | undefined,
  at = new Date(),
): number | null {
  if (provider === 'ollama' || provider === 'lmstudio') return 0;
  if (LOCAL_PROVIDERS.includes(provider)) return null; // CLIs: billed by the user's own plan
  const found = entryFor(provider, model);
  const rate: Rate | null = found
    ? rateAt(found.entry, found.peakUtc, tokens.input, at)
    : live
      ? [live.input, live.output]
      : null;
  if (!rate) return null;
  return (tokens.input * rate[0] + tokens.output * rate[1]) / 1_000_000;
}
