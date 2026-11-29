import { escapeHTML as esc } from './analysis-view.js';
import { validOutcomePrice } from './pick-odds.js';
const scope = { unknown: 'Źródło nie potwierdza zasad rozliczenia (np. dogrywki).', regulation_90: 'Wynik po 90 minutach', including_overtime: 'Z dogrywką', including_overtime_shootout: 'Z dogrywką i karnymi' };
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' }) : 'niepodany';
const decimal = value => value.toLocaleString('pl-PL', { maximumFractionDigits: 3 });
const priceValid = value => typeof value === 'number' && Number.isFinite(value) && value >= 1.01 && value <= 1000;
const halfPoint = value => typeof value === 'number' && Number.isFinite(value) && value >= 1.5 && value <= 599.5 && Number.isInteger(value * 2) && !Number.isInteger(value);

function selection(row, quote, event) {
  if (['total_points', 'total_goals'].includes(quote.market)) {
    const direction = row.direction || row.side;
    const valid = quote.market === 'total_goals' ? ['nhl', 'football'].includes(event.sport) && quote.line >= 0.5 && quote.line <= (event.sport === 'football' ? 15.5 : 25.5) && quote.line % 1 === 0.5 : halfPoint(quote.line);
    return valid && ['over', 'under'].includes(direction) ? `${direction === 'over' ? 'Powyżej' : 'Poniżej'} ${decimal(quote.line)} ${quote.market === 'total_goals' ? 'gola' : 'pkt'}` : null;
  }
  return row.side === 'home' ? event.home : row.side === 'away' ? event.away : row.side === 'draw' ? 'Remis' : null;
}

function ruleLink(basis) {
  if (!basis || typeof basis.url !== 'string') return '';
  let url;
  try { url = new URL(basis.url); } catch { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  return `<details class="small"><summary>Źródło zasad rozliczenia</summary><a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(basis.provider || 'Dokument źródłowy')}</a>${basis.section ? ` • ${esc(basis.section)}` : ''}</details>`;
}

export function oddsHTML(data, event, { now = Date.now() } = {}) {
  const current = typeof now === 'number' ? now : Date.parse(now);
  const start = Date.parse(event?.date || event?.startTime);
  const compatible = data?.fixtureId === event?.id && data?.sport === event?.sport && data?.route === event?.route
    && data?.homeId === event?.homeId && data?.awayId === event?.awayId
    && Number.isFinite(start) && Date.parse(data.startTime) === start;
  const recent = value => Number.isFinite(Date.parse(value)) && Date.parse(value) <= current + 60000 && current - Date.parse(value) <= 5 * 60000;
  const open = Number.isFinite(current) && event?.state === 'pre' && start > current;
  const quotes = compatible && open && recent(data.fetchedAt) && data.status === 'available' && Array.isArray(data.quotes) ? data.quotes : [];
  const rendered = quotes.flatMap(quote => {
    if (!quote || typeof quote.provider !== 'string' || !Array.isArray(quote.outcomes) || quote.freshness === 'stale' || !recent(quote.observedAt)
      || [data.observationValidUntil, quote.observationValidUntil].some(value => value != null && (!Number.isFinite(Date.parse(value)) || Date.parse(value) < current))
      || !quote.outcomes.every(validOutcomePrice)) return [];
    if (!['winner', 'total_points', 'total_goals'].includes(quote.market)) return [];
    if (quote.quotedAt != null && (!Number.isFinite(Date.parse(quote.quotedAt)) || Date.parse(quote.quotedAt) > Date.parse(quote.observedAt) || current - Date.parse(quote.quotedAt) > 10 * 60000)) return [];
    const expected = quote.market === 'winner' ? ['home', 'away', ...(event.sport === 'football' ? ['draw'] : [])] : ['over', 'under'];
    const sides = quote.outcomes.map(row => row.direction || row.side);
    if (sides.length !== expected.length || expected.some(side => sides.filter(value => value === side).length !== 1)
      || quote.outcomes.some(row => row.direction != null && row.side != null && row.direction !== row.side || row.line != null && row.line !== quote.line)) return [];
    const outcomes = quote.outcomes.flatMap(row => {
      const label = row && selection(row, quote, event);
      return label && priceValid(row.decimal) ? [{ ...row, label }] : [];
    });
    if (!outcomes.length) return [];
    const total = ['total_points', 'total_goals'].includes(quote.market), goals = quote.market === 'total_goals', unit = goals ? 'gola' : 'pkt';
    const directions = outcomes.map(row => row.direction || row.side);
    const canUseLine = total && (event.sport === 'nba' || event.sport === 'nhl' || event.sport === 'football') && event.state === 'pre' && start > current
      && quote.scope === (event.sport === 'football' ? 'regulation_90' : event.sport === 'nhl' ? 'including_overtime_shootout' : 'including_overtime') && (goals ? quote.line >= 0.5 && quote.line <= (event.sport === 'football' ? 15.5 : 25.5) && quote.line % 1 === 0.5 : halfPoint(quote.line)) && directions.includes('over') && directions.includes('under')
      && quote.freshness !== 'stale' && recent(data.fetchedAt) && recent(quote.observedAt);
    return [`<div class="odds-quote"><p><b>${esc(quote.provider)}</b> • ${esc(quote.marketLabel || (total ? goals ? 'Suma goli' : 'Suma punktów' : 'Wynik meczu'))}${total ? ` • linia ${decimal(quote.line)} ${unit}` : ''}</p><p class="small">${esc(scope[quote.scope] || scope.unknown)}</p><div class="scroll"><table><thead><tr><th>Wybór</th><th>Kurs dziesiętny</th><th>Kurs amerykański</th></tr></thead><tbody>${outcomes.map(row => `<tr><td>${esc(row.label)}</td><td>${decimal(row.decimal)}</td><td>${Number.isFinite(row.american) ? esc(row.american > 0 ? '+' + row.american : row.american) : '—'}</td></tr>`).join('')}</tbody></table></div>${canUseLine ? `<button type="button" data-use-source-line data-line="${quote.line}" data-provider="${esc(quote.provider)}">Porównaj linię z odczytu ${decimal(quote.line)} ${unit}</button>` : ''}<p class="small">Aktualizacja kursu w źródle: ${esc(date(quote.quotedAt))}. ${quote.freshness === 'unverified' ? 'Świeżość niepotwierdzona.' : quote.freshness === 'stale' ? 'Kurs starszy niż 10 minut.' : 'Źródłowy znacznik aktualizacji mieści się w ostatnich 10 minutach.'}<br>Pobrano: ${esc(date(quote.observedAt))}. Tego odczytu nie używamy automatycznie w ocenie opłacalności ani w dzienniku.</p>${ruleLink(quote.scopeBasis)}</div>`];
  });
  return `<section class="panel odds-panel"><h3>Kursy ze źródła — odczyt informacyjny</h3>${rendered.length ? rendered.join('') : `<p class="small">${esc(data?.reason || 'Brak potwierdzonego odczytu kursów dla tego meczu. Kurs możesz wpisać ręcznie w dzienniku.')}</p>`}${rendered.length ? `<p class="small">${esc(data.source)}. ${esc((data.notes || []).join(' '))}</p>` : ''}</section>`;
}
