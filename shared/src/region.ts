/**
 * Where live calls may run. The agent uses Gemini's free tier, and Google's terms
 * (https://ai.google.dev/gemini-api/terms, read 2026-12-24) limit it twice:
 *  - an app may be offered only in Google's available regions, and
 *  - users in the EEA, Switzerland and the UK need a paid plan.
 * Everyone else gets a recorded call. Unknown countries count as not allowed.
 */
export const REGION_HEADER = 'x-debrief-region';

const codes = (s: string): ReadonlySet<string> => new Set(s.trim().split(/\s+/));

/**
 * EEA, Switzerland and the UK. Also their territories with their own country code that are part of the
 * EU, or close enough to be treated the same (Crown Dependencies, Gibraltar, Svalbard).
 */
export const PAID_ONLY_COUNTRIES = codes(`
  AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE
  IS LI NO CH GB
  AX GF GP MF MQ RE YT GG GI IM JE SJ
`);

/** Google's available regions (https://ai.google.dev/gemini-api/docs/available-regions, read 2026-12-24), minus the list above. */
export const LIVE_COUNTRIES = codes(`
  AD AE AG AI AL AM AO AQ AR AS AU AW AZ BA BB BD BF BH BI BJ BL BM BN BO BQ BR BS BT BW BZ CA CC CD CF CG CI CK CL CM
  CO CR CV CW CX DJ DM DO DZ EC EG EH ER ET FJ FK FM FO GA GD GE GH GL GM GN GQ GS GT GU GW GY HM HN HT ID IL IN IO
  IQ JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LK LR LS LY MA MC MD ME MG MH MK ML MN MP MR MS MU MV MW MX MY
  MZ NA NC NE NF NG NI NP NR NU NZ OM PA PE PG PH PK PM PN PR PS PW PY QA RS RW SA SB SC SD SG SH SL SM SN SO SR SS
  ST SV SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE ZA ZM ZW
`);

export type RegionReason = 'allowed' | 'paid_only' | 'unavailable' | 'unknown';

export interface RegionVerdict {
  /** ISO 3166-1 alpha-2 code, or null when it could not be determined. */
  country: string | null;
  live: boolean;
  reason: RegionReason;
}

export function regionVerdict(country: string | null | undefined): RegionVerdict {
  const c = country?.trim().toUpperCase() ?? '';
  // XX and T1 (Tor) are what CDNs send when there is no country.
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX') return { country: null, live: false, reason: 'unknown' };
  if (PAID_ONLY_COUNTRIES.has(c)) return { country: c, live: false, reason: 'paid_only' };
  if (LIVE_COUNTRIES.has(c)) return { country: c, live: true, reason: 'allowed' };
  return { country: c, live: false, reason: 'unavailable' };
}

/** The one plain line a visitor sees when live calls are off for them. */
export const REGION_NOTICE: Record<Exclude<RegionReason, 'allowed'>, string> = {
  paid_only: 'Live calls are off in your region: Google’s free AI plan can’t serve the EEA, UK or Switzerland. Hear a real recorded call instead.',
  unavailable: 'Live calls are off in your region: Google’s AI service isn’t offered there. Hear a real recorded call instead.',
  unknown: 'Live calls are off: we couldn’t tell your country, and Google’s free AI plan isn’t allowed everywhere. Hear a real recorded call instead.',
};

/** Signed by the web host, checked by the API. `s` is the browser session it was issued to, `e` its expiry in ms. */
export interface RegionClaims {
  c: string;
  s: string;
  e: number;
}

/** What GET /api/region on the web host returns. */
export interface RegionResponse {
  country: string | null;
  token: string | null;
}
