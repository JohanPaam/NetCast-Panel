// Carte du monde des spectateurs : continents (world-atlas, 110 m) + bulles par pays (connexions actives), projection Natural Earth.
import { useMemo, useState } from 'react';
import { geoNaturalEarth1, geoPath, geoCentroid } from 'd3-geo';
import { feature } from 'topojson-client';
import land from 'world-atlas/land-110m.json';
import countries from 'world-atlas/countries-110m.json';

// ISO 3166-1 numérique (ids de world-atlas) → alpha-2 (codes GeoIP du panel)
const NUM2A2 = { 4: 'AF', 8: 'AL', 12: 'DZ', 24: 'AO', 32: 'AR', 51: 'AM', 36: 'AU', 40: 'AT', 31: 'AZ', 44: 'BS', 50: 'BD', 112: 'BY', 56: 'BE', 84: 'BZ', 204: 'BJ', 64: 'BT', 68: 'BO', 70: 'BA', 72: 'BW', 76: 'BR', 96: 'BN', 100: 'BG', 854: 'BF', 108: 'BI', 116: 'KH', 120: 'CM', 124: 'CA', 140: 'CF', 148: 'TD', 152: 'CL', 156: 'CN', 170: 'CO', 178: 'CG', 180: 'CD', 188: 'CR', 384: 'CI', 191: 'HR', 192: 'CU', 196: 'CY', 203: 'CZ', 208: 'DK', 262: 'DJ', 214: 'DO', 218: 'EC', 818: 'EG', 222: 'SV', 226: 'GQ', 232: 'ER', 233: 'EE', 231: 'ET', 238: 'FK', 242: 'FJ', 246: 'FI', 250: 'FR', 260: 'TF', 266: 'GA', 270: 'GM', 268: 'GE', 276: 'DE', 288: 'GH', 300: 'GR', 304: 'GL', 320: 'GT', 324: 'GN', 624: 'GW', 328: 'GY', 332: 'HT', 340: 'HN', 348: 'HU', 352: 'IS', 356: 'IN', 360: 'ID', 364: 'IR', 368: 'IQ', 372: 'IE', 376: 'IL', 380: 'IT', 388: 'JM', 392: 'JP', 400: 'JO', 398: 'KZ', 404: 'KE', 408: 'KP', 410: 'KR', 414: 'KW', 417: 'KG', 418: 'LA', 428: 'LV', 422: 'LB', 426: 'LS', 430: 'LR', 434: 'LY', 440: 'LT', 442: 'LU', 807: 'MK', 450: 'MG', 454: 'MW', 458: 'MY', 466: 'ML', 470: 'MT', 478: 'MR', 484: 'MX', 498: 'MD', 496: 'MN', 499: 'ME', 504: 'MA', 508: 'MZ', 104: 'MM', 516: 'NA', 524: 'NP', 528: 'NL', 540: 'NC', 554: 'NZ', 558: 'NI', 562: 'NE', 566: 'NG', 578: 'NO', 512: 'OM', 586: 'PK', 591: 'PA', 598: 'PG', 600: 'PY', 604: 'PE', 608: 'PH', 616: 'PL', 620: 'PT', 630: 'PR', 634: 'QA', 642: 'RO', 643: 'RU', 646: 'RW', 682: 'SA', 686: 'SN', 688: 'RS', 694: 'SL', 703: 'SK', 705: 'SI', 90: 'SB', 706: 'SO', 710: 'ZA', 728: 'SS', 724: 'ES', 144: 'LK', 729: 'SD', 740: 'SR', 748: 'SZ', 752: 'SE', 756: 'CH', 760: 'SY', 158: 'TW', 762: 'TJ', 834: 'TZ', 764: 'TH', 626: 'TL', 768: 'TG', 780: 'TT', 788: 'TN', 792: 'TR', 795: 'TM', 800: 'UG', 804: 'UA', 784: 'AE', 826: 'GB', 840: 'US', 858: 'UY', 860: 'UZ', 548: 'VU', 862: 'VE', 704: 'VN', 887: 'YE', 894: 'ZM', 716: 'ZW', 275: 'PS', 732: 'EH', 10: 'AQ', 882: 'WS', 702: 'SG', 48: 'BH', 480: 'MU', 174: 'KM', 132: 'CV', 678: 'ST', 462: 'MV', 585: 'PW', 583: 'FM', 584: 'MH', 296: 'KI', 776: 'TO', 798: 'TV', 520: 'NR', 580: 'MP', 316: 'GU', 16: 'AS', 850: 'VI', 92: 'VG', 136: 'KY', 60: 'BM', 660: 'AI', 500: 'MS', 52: 'BB', 308: 'GD', 662: 'LC', 670: 'VC', 28: 'AG', 659: 'KN', 212: 'DM', 533: 'AW', 531: 'CW', 534: 'SX', 254: 'GF', 312: 'GP', 474: 'MQ', 638: 'RE', 175: 'YT', 258: 'PF', 876: 'WF', 666: 'PM', 492: 'MC', 20: 'AD', 674: 'SM', 336: 'VA', 438: 'LI', 234: 'FO', 744: 'SJ', 833: 'IM', 831: 'GG', 832: 'JE', 292: 'GI', 344: 'HK', 446: 'MO', 408: 'KP' };

const NAMES_FR = { FR: 'France', BE: 'Belgique', CH: 'Suisse', DE: 'Allemagne', ES: 'Espagne', IT: 'Italie', GB: 'Royaume-Uni', US: 'États-Unis', CA: 'Canada', MA: 'Maroc', DZ: 'Algérie', TN: 'Tunisie', PT: 'Portugal', NL: 'Pays-Bas', LU: 'Luxembourg', SN: 'Sénégal', CI: 'Côte d\'Ivoire', CM: 'Cameroun', CD: 'RD Congo', RE: 'La Réunion', GP: 'Guadeloupe', MQ: 'Martinique', GF: 'Guyane', PF: 'Polynésie', NC: 'Nouvelle-Calédonie', MG: 'Madagascar', MU: 'Maurice', HT: 'Haïti', TR: 'Turquie', PL: 'Pologne', RO: 'Roumanie', BR: 'Brésil', MX: 'Mexique', AU: 'Australie', JP: 'Japon', CN: 'Chine', IN: 'Inde', RU: 'Russie', AE: 'Émirats', SA: 'Arabie saoudite', QA: 'Qatar', IL: 'Israël', EG: 'Égypte', ZA: 'Afrique du Sud', NG: 'Nigeria', GH: 'Ghana', KE: 'Kenya', AT: 'Autriche', IE: 'Irlande', SE: 'Suède', NO: 'Norvège', DK: 'Danemark', FI: 'Finlande', GR: 'Grèce', CZ: 'Tchéquie', HU: 'Hongrie', UA: 'Ukraine', AR: 'Argentine', CL: 'Chili', CO: 'Colombie', TH: 'Thaïlande', VN: 'Vietnam', ID: 'Indonésie', PH: 'Philippines', KR: 'Corée du Sud', SG: 'Singapour', MY: 'Malaisie', NZ: 'Nouvelle-Zélande', LB: 'Liban', ML: 'Mali', BF: 'Burkina Faso', GA: 'Gabon', TG: 'Togo', BJ: 'Bénin', GN: 'Guinée', NE: 'Niger', TD: 'Tchad', CG: 'Congo', KM: 'Comores', DJ: 'Djibouti', MC: 'Monaco', AD: 'Andorre' };
export const countryName = (a2) => NAMES_FR[a2] || (() => { try { return new Intl.DisplayNames(['fr'], { type: 'region' }).of(a2); } catch { return a2; } })();

const W = 960, H = 470;
export default function WorldMap({ counts = {}, accent = '#4c6eff' }) {
  const [hover, setHover] = useState(null);
  const { landPath, bubbles } = useMemo(() => {
    const proj = geoNaturalEarth1().fitSize([W, H], { type: 'Sphere' });
    const path = geoPath(proj);
    const landF = feature(land, land.objects.land);
    const cF = feature(countries, countries.objects.countries).features;
    const centroids = {}; for (const f of cF) { const a2 = NUM2A2[Number(f.id)]; if (a2) centroids[a2] = proj(geoCentroid(f)); }
    const max = Math.max(1, ...Object.values(counts));
    const bubbles = Object.entries(counts).filter(([k]) => centroids[k]).map(([k, n]) => ({ k, n, x: centroids[k][0], y: centroids[k][1], r: 4 + 22 * Math.sqrt(n / max) })).sort((a, b) => b.n - a.n);
    return { landPath: path(landF), bubbles };
  }, [JSON.stringify(counts)]);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return <div className="relative w-full">
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Spectateurs par pays">
      <defs>
        <radialGradient id="wm-bubble"><stop offset="0%" stopColor={accent} stopOpacity=".95" /><stop offset="60%" stopColor={accent} stopOpacity=".45" /><stop offset="100%" stopColor={accent} stopOpacity=".05" /></radialGradient>
        <linearGradient id="wm-land" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="currentColor" stopOpacity=".22" /><stop offset="100%" stopColor="currentColor" stopOpacity=".10" /></linearGradient>
      </defs>
      <path d={landPath} fill="url(#wm-land)" stroke="currentColor" strokeOpacity=".18" strokeWidth=".6" className="text-slate-300" />
      {bubbles.map((b) => <g key={b.k} onMouseEnter={() => setHover(b)} onMouseLeave={() => setHover(null)} className="cursor-default">
        <circle cx={b.x} cy={b.y} r={b.r * 1.9} fill="url(#wm-bubble)" opacity=".55" />
        <circle cx={b.x} cy={b.y} r={Math.max(3, b.r * .45)} fill={accent} stroke="#fff" strokeOpacity=".7" strokeWidth="1" />
      </g>)}
    </svg>
    {hover && <div className="absolute top-2 left-2 text-xs bg-bg-2 border border-line rounded-lg px-2 py-1 shadow"><b>{countryName(hover.k)}</b> · {hover.n} {hover.n > 1 ? 'spectateurs' : 'spectateur'}{total ? ` · ${Math.round((hover.n / total) * 100)} %` : ''}</div>}
    {!bubbles.length && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">Aucun spectateur géolocalisé pour le moment</div>}
  </div>;
}
