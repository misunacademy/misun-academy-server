/**
 * Load test for the public, unauthenticated API paths the storefront calls on
 * every visit. Run against STAGING only (never production):
 *
 *   # staging API started with NODE_ENV=stage and RATE_LIMIT_DISABLED=true,
 *   # otherwise the per-IP limiter (300 req / 15 min) is all you measure.
 *   k6 run -e BASE_URL=https://staging-api.example.com load/k6-public.js
 *
 * Thresholds fail the run if p95 latency > 500 ms or > 1% of requests fail.
 * The VU profile models ~200 concurrent visitors; raise TARGET_VUS to probe.
 * Results only describe the hardware/database you ran against.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:5000';
const API = `${BASE}/api/v1`;
const TARGET = Number(__ENV.TARGET_VUS || 200);

export const options = {
  scenarios: {
    storefront: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: Math.round(TARGET / 4) },
        { duration: '3m', target: TARGET },
        { duration: '3m', target: TARGET },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500', 'p(99)<1500'],
    'http_req_duration{endpoint:courses}': ['p(95)<500'],
    'http_req_duration{endpoint:settings}': ['p(95)<300'],
  },
};

const get = (url, endpoint) => {
  const res = http.get(url, { tags: { endpoint } });
  check(res, {
    [`${endpoint} 200`]: (r) => r.status === 200,
    [`${endpoint} not rate limited`]: (r) => r.status !== 429,
  });
  return res;
};

export default function () {
  // What a visitor's first page load triggers.
  get(`${API}/settings`, 'settings');
  get(`${API}/courses`, 'courses');
  get(`${API}/batches/current-enrollment`, 'current_batch');
  get(`${API}/bootcamp/current`, 'bootcamp_current');
  get(`${API}/announcements/live`, 'announcements');
  get(`${API}/digital-products?limit=12`, 'digital_products');
  sleep(1 + Math.random() * 2); // think time
}

export function handleSummary(data) {
  return { 'load/summary.json': JSON.stringify(data, null, 2) };
}
