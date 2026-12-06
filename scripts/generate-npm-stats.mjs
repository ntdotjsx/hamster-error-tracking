#!/usr/bin/env node

import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'hamster-error-tracking';
const API_BASE = 'https://api.npmjs.org/downloads';
const REQUEST_TIMEOUT_MS = 15_000;

const ENDPOINTS = {
  weekly: `${API_BASE}/point/last-week/${encodeURIComponent(PACKAGE_NAME)}`,
  monthly: `${API_BASE}/point/last-month/${encodeURIComponent(PACKAGE_NAME)}`,
  daily: `${API_BASE}/range/last-month/${encodeURIComponent(PACKAGE_NAME)}`,
};

const CANVAS = {
  width: 800,
  height: 320,
  radius: 12,
};

const CHART = {
  left: 64,
  right: 772,
  top: 140,
  bottom: 264,
};

const FONT_FAMILY = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

const THEMES = {
  dark: {
    id: 'dark',
    bg: '#0d1117',
    cardBg: '#161b22',
    border: '#30363d',
    grid: '#21262d',
    textPrimary: '#f0f6fc',
    textSecondary: '#8b949e',
    accent: '#58a6ff',
    badgeBg: '#1f2937',
    badgeBorder: '#30363d',
    areaTopOpacity: 0.28,
    areaBottomOpacity: 0.0,
    haloOpacity: 0.22,
  },
  light: {
    id: 'light',
    bg: '#ffffff',
    cardBg: '#f6f8fa',
    border: '#d0d7de',
    grid: '#eaeef2',
    textPrimary: '#1f2328',
    textSecondary: '#656d76',
    accent: '#0969da',
    badgeBg: '#eff6ff',
    badgeBorder: '#b6e3ff',
    areaTopOpacity: 0.2,
    areaBottomOpacity: 0.0,
    haloOpacity: 0.18,
  },
};

const intFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

const decimalFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});

const compactFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Escapes special characters for safe XML/SVG text and attribute interpolation.
 */
function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function isNonNegativeFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isIsoDateString(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function formatMetricNumber(value) {
  if (!Number.isFinite(value) || value < 0) return '0';
  return intFormatter.format(Math.round(value));
}

function formatAverageNumber(value) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 100) return intFormatter.format(Math.round(value));
  return decimalFormatter.format(value);
}

function formatAxisTick(value) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 10_000) return compactFormatter.format(value);
  return intFormatter.format(Math.round(value));
}

function formatShortDate(isoDate) {
  if (!isIsoDateString(isoDate)) return '';
  const [, monthStr, dayStr] = isoDate.split('-');
  const monthIdx = Number(monthStr) - 1;
  const day = Number(dayStr);
  if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day)) return isoDate;
  return `${monthNames[monthIdx]} ${day}`;
}

function formatUtcTimestamp(date) {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

/**
 * Fetches JSON from an npm Downloads API endpoint with timeout and validation.
 */
async function fetchJson(url, label) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `${PACKAGE_NAME}-stats-generator`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`npm API request for ${label} failed with HTTP ${response.status} (${url})`);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error(`Invalid JSON from npm API for ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!data || typeof data !== 'object') {
    throw new Error(`Unexpected response payload from npm API for ${label}`);
  }

  if (typeof data.error === 'string' && data.error.length > 0) {
    throw new Error(`npm API returned error for ${label}: ${data.error}`);
  }

  return data;
}

function validatePointResponse(data, label) {
  if (!isNonNegativeFiniteNumber(data.downloads)) {
    throw new Error(`Invalid "downloads" value in ${label} response`);
  }
  return {
    downloads: data.downloads,
    start: isIsoDateString(data.start) ? data.start : '',
    end: isIsoDateString(data.end) ? data.end : '',
  };
}

function validateRangeResponse(data) {
  if (!Array.isArray(data.downloads)) {
    throw new Error('Invalid "downloads" array in daily history response');
  }

  const series = [];
  for (const entry of data.downloads) {
    if (!entry || typeof entry !== 'object') continue;
    if (!isIsoDateString(entry.day) || !isNonNegativeFiniteNumber(entry.downloads)) continue;
    series.push({
      day: entry.day,
      downloads: entry.downloads,
    });
  }

  series.sort((a, b) => a.day.localeCompare(b.day));
  return series;
}

/**
 * Computes nice rounded Y-axis ceiling and 4 evenly spaced ticks (0 to yMax).
 */
function computeYAxisScale(maxValue) {
  const safeMax = Number.isFinite(maxValue) && maxValue > 0 ? maxValue : 0;
  if (safeMax === 0) {
    return { yMax: 3, ticks: [0, 1, 2, 3] };
  }

  const targetStep = safeMax / 3;
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const normalized = targetStep / magnitude;

  const niceSteps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const niceNormalized = niceSteps.find((s) => normalized <= s) ?? 10;

  let step = Math.ceil(niceNormalized * magnitude);
  if (step * 3 < safeMax) {
    step = Math.ceil(safeMax / 3);
  }
  const yMax = Math.max(step * 3, 3);
  return {
    yMax,
    ticks: [0, step, step * 2, yMax],
  };
}

/**
 * Builds a smooth monotonic cubic spline SVG path (Fritsch-Carlson) so the line
 * never overshoots below zero or above local peaks.
 */
function buildSmoothLinePath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const n = points.length;
  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const slopes = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x;
    dy[i] = points[i + 1].y - points[i].y;
    slopes[i] = dx[i] === 0 ? 0 : dy[i] / dx[i];
  }

  const tangents = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  let pathData = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const segDx = dx[i];
    const cp1x = points[i].x + segDx / 3;
    const cp1y = points[i].y + (tangents[i] * segDx) / 3;
    const cp2x = points[i + 1].x - segDx / 3;
    const cp2y = points[i + 1].y - (tangents[i + 1] * segDx) / 3;
    pathData += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }

  return pathData;
}

function selectXAxisIndices(length) {
  if (length <= 0) return [];
  if (length === 1) return [0];
  const tickCount = Math.min(5, length);
  const indices = new Set();
  for (let i = 0; i < tickCount; i++) {
    const idx = Math.round((i * (length - 1)) / (tickCount - 1));
    indices.add(idx);
  }
  return [...indices].sort((a, b) => a - b);
}

function renderSvg(stats, theme) {
  const plotWidth = CHART.right - CHART.left;
  const plotHeight = CHART.bottom - CHART.top;

  const { yMax, ticks } = computeYAxisScale(stats.peakDownloads);

  const series = stats.daily;
  const points = series.map((entry, index) => {
    const ratioX = series.length > 1 ? index / (series.length - 1) : 0.5;
    const ratioY = yMax > 0 ? Math.min(Math.max(entry.downloads / yMax, 0), 1) : 0;
    return {
      x: CHART.left + ratioX * plotWidth,
      y: CHART.bottom - ratioY * plotHeight,
      day: entry.day,
      downloads: entry.downloads,
    };
  });

  const linePath = buildSmoothLinePath(points);
  const areaPath =
    points.length >= 2
      ? `${linePath} L ${points[points.length - 1].x.toFixed(2)} ${CHART.bottom.toFixed(2)} L ${points[0].x.toFixed(2)} ${CHART.bottom.toFixed(2)} Z`
      : '';

  const peakPoint =
    stats.peakDownloads > 0 && stats.peakIndex >= 0 && stats.peakIndex < points.length
      ? points[stats.peakIndex]
      : null;

  const gridLinesMarkup = ticks
    .map((tick) => {
      const ratio = yMax > 0 ? tick / yMax : 0;
      const y = CHART.bottom - ratio * plotHeight;
      return [
        `    <line x1="${CHART.left}" y1="${y.toFixed(2)}" x2="${CHART.right}" y2="${y.toFixed(2)}" stroke="${theme.grid}" stroke-width="1" />`,
        `    <text x="${CHART.left - 10}" y="${(y + 4).toFixed(2)}" text-anchor="end" fill="${theme.textSecondary}" font-size="11" font-weight="500">${escapeXml(formatAxisTick(tick))}</text>`,
      ].join('\n');
    })
    .join('\n');

  const xIndices = selectXAxisIndices(points.length);
  const xLabelsMarkup = xIndices
    .map((idx, pos) => {
      const pt = points[idx];
      const anchor = pos === 0 ? 'start' : pos === xIndices.length - 1 ? 'end' : 'middle';
      return `    <text x="${pt.x.toFixed(2)}" y="${CHART.bottom + 18}" text-anchor="${anchor}" fill="${theme.textSecondary}" font-size="11">${escapeXml(formatShortDate(pt.day))}</text>`;
    })
    .join('\n');

  const kpiCards = [
    {
      label: 'Weekly Downloads',
      value: formatMetricNumber(stats.weeklyDownloads),
    },
    {
      label: 'Monthly Downloads',
      value: formatMetricNumber(stats.monthlyDownloads),
    },
    {
      label: 'Daily Average',
      value: formatAverageNumber(stats.averageDailyDownloads),
    },
    {
      label: stats.peakDay ? `Peak · ${formatShortDate(stats.peakDay)}` : 'Peak Daily',
      value: formatMetricNumber(stats.peakDownloads),
    },
  ];

  const cardWidth = 177;
  const cardGap = 12;
  const cardTop = 62;
  const cardHeight = 56;

  const kpiCardsMarkup = kpiCards
    .map((card, i) => {
      const x = 28 + i * (cardWidth + cardGap);
      return [
        `    <rect x="${x}" y="${cardTop}" width="${cardWidth}" height="${cardHeight}" rx="8" fill="${theme.cardBg}" stroke="${theme.border}" stroke-width="1" />`,
        `    <text x="${x + 14}" y="${cardTop + 21}" fill="${theme.textSecondary}" font-size="11" font-weight="500">${escapeXml(card.label)}</text>`,
        `    <text x="${x + 14}" y="${cardTop + 44}" fill="${theme.textPrimary}" font-size="20" font-weight="700">${escapeXml(card.value)}</text>`,
      ].join('\n');
    })
    .join('\n');

  const chartBodyMarkup =
    points.length >= 2
      ? [
          `    <path d="${areaPath}" fill="url(#areaGradient-${theme.id})" />`,
          `    <path d="${linePath}" fill="none" stroke="${theme.accent}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" />`,
          peakPoint
            ? [
                `    <circle cx="${peakPoint.x.toFixed(2)}" cy="${peakPoint.y.toFixed(2)}" r="7" fill="${theme.accent}" fill-opacity="${theme.haloOpacity}" />`,
                `    <circle cx="${peakPoint.x.toFixed(2)}" cy="${peakPoint.y.toFixed(2)}" r="3.5" fill="${theme.accent}" stroke="${theme.bg}" stroke-width="1.5" />`,
              ].join('\n')
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : points.length === 1
        ? `    <circle cx="${points[0].x.toFixed(2)}" cy="${points[0].y.toFixed(2)}" r="4" fill="${theme.accent}" />`
        : `    <text x="${((CHART.left + CHART.right) / 2).toFixed(2)}" y="${((CHART.top + CHART.bottom) / 2).toFixed(2)}" text-anchor="middle" fill="${theme.textSecondary}" font-size="12">No download history available</text>`;

  const ariaLabel = `${PACKAGE_NAME} npm download statistics: ${formatMetricNumber(stats.weeklyDownloads)} weekly downloads, ${formatMetricNumber(stats.monthlyDownloads)} monthly downloads, ${formatAverageNumber(stats.averageDailyDownloads)} daily average, ${formatMetricNumber(stats.peakDownloads)} peak daily downloads.`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS.width}" height="${CANVAS.height}" viewBox="0 0 ${CANVAS.width} ${CANVAS.height}" role="img" aria-label="${escapeXml(ariaLabel)}">
  <title>${escapeXml(`${PACKAGE_NAME} npm Download Analytics`)}</title>
  <defs>
    <linearGradient id="areaGradient-${theme.id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${theme.accent}" stop-opacity="${theme.areaTopOpacity}" />
      <stop offset="100%" stop-color="${theme.accent}" stop-opacity="${theme.areaBottomOpacity}" />
    </linearGradient>
    <clipPath id="chartClip-${theme.id}">
      <rect x="${CHART.left - 10}" y="${CHART.top - 10}" width="${plotWidth + 20}" height="${plotHeight + 16}" />
    </clipPath>
  </defs>

  <g font-family="${escapeXml(FONT_FAMILY)}">
    <!-- Background -->
    <rect x="0.5" y="0.5" width="${CANVAS.width - 1}" height="${CANVAS.height - 1}" rx="${CANVAS.radius}" fill="${theme.bg}" stroke="${theme.border}" stroke-width="1" />

    <!-- Header -->
    <circle cx="34" cy="36" r="4.5" fill="${theme.accent}" />
    <text x="48" y="41" fill="${theme.textPrimary}" font-size="16" font-weight="600">${escapeXml(PACKAGE_NAME)}</text>
    <rect x="246" y="25" width="40" height="20" rx="10" fill="${theme.badgeBg}" stroke="${theme.badgeBorder}" stroke-width="1" />
    <text x="266" y="39" text-anchor="middle" fill="${theme.accent}" font-size="11" font-weight="600">npm</text>
    <text x="772" y="40" text-anchor="end" fill="${theme.textSecondary}" font-size="12">Download Analytics · Last 30 Days</text>

    <!-- KPI Cards -->
${kpiCardsMarkup}

    <!-- Chart Grid & Y-Axis -->
${gridLinesMarkup}

    <!-- Area Line Chart -->
    <g clip-path="url(#chartClip-${theme.id})">
${chartBodyMarkup}
    </g>

    <!-- X-Axis Labels -->
${xLabelsMarkup}

    <!-- Footer -->
    <text x="28" y="305" fill="${theme.textSecondary}" font-size="11">Data via npm Registry</text>
    <text x="772" y="305" text-anchor="end" fill="${theme.textSecondary}" font-size="11">${escapeXml(`Updated ${stats.updatedAtUtc}`)}</text>
  </g>
</svg>
`;
}

async function writeFileAtomically(filePath, content) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function main() {
  const [weeklyRaw, monthlyRaw, dailyRaw] = await Promise.all([
    fetchJson(ENDPOINTS.weekly, 'weekly downloads'),
    fetchJson(ENDPOINTS.monthly, 'monthly downloads'),
    fetchJson(ENDPOINTS.daily, 'daily download history'),
  ]);

  const weekly = validatePointResponse(weeklyRaw, 'weekly downloads');
  const monthly = validatePointResponse(monthlyRaw, 'monthly downloads');
  const daily = validateRangeResponse(dailyRaw);

  const totalDaily = daily.reduce((sum, item) => sum + item.downloads, 0);
  const averageDailyDownloads = daily.length > 0 ? totalDaily / daily.length : 0;

  let peakDownloads = 0;
  let peakDay = '';
  let peakIndex = -1;
  for (let i = 0; i < daily.length; i++) {
    if (daily[i].downloads >= peakDownloads) {
      peakDownloads = daily[i].downloads;
      peakDay = daily[i].day;
      peakIndex = i;
    }
  }

  const stats = {
    packageName: PACKAGE_NAME,
    weeklyDownloads: weekly.downloads,
    monthlyDownloads: monthly.downloads,
    averageDailyDownloads,
    peakDownloads,
    peakDay,
    peakIndex,
    daily,
    updatedAtUtc: formatUtcTimestamp(new Date()),
  };

  const darkSvg = renderSvg(stats, THEMES.dark);
  const lightSvg = renderSvg(stats, THEMES.light);

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '..');
  const assetsDir = path.join(repoRoot, 'assets');

  const darkPath = path.join(assetsDir, 'npm-stats-dark.svg');
  const lightPath = path.join(assetsDir, 'npm-stats-light.svg');

  await Promise.all([
    writeFileAtomically(darkPath, darkSvg),
    writeFileAtomically(lightPath, lightSvg),
  ]);

  console.log(`Generated npm download analytics for ${PACKAGE_NAME}:`);
  console.log(`  Weekly:  ${formatMetricNumber(stats.weeklyDownloads)}`);
  console.log(`  Monthly: ${formatMetricNumber(stats.monthlyDownloads)}`);
  console.log(`  Daily avg: ${formatAverageNumber(stats.averageDailyDownloads)} (${daily.length} days)`);
  console.log(`  Peak day:  ${formatMetricNumber(stats.peakDownloads)}${peakDay ? ` (${peakDay})` : ''}`);
  console.log(`  Updated: ${stats.updatedAtUtc}`);
  console.log(`  Files:   assets/npm-stats-dark.svg, assets/npm-stats-light.svg`);
}

main().catch((error) => {
  console.error(`Failed to generate npm stats SVG: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
