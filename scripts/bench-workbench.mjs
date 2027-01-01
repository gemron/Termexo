import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));
const root = dirname(scripts);
const dist = join(root, 'apps/desktop-ui/dist/desktop-ui/browser');
const inspect = process.argv.includes('--inspect');
const ci = process.argv.includes('--ci');
const reportPath = resolve(root, process.env.TERMEXO_BENCH_DIR || 'validation-results/workbench');
const thresholds = { open: 300, echo: 100 };

function stats(values) {
  assert.ok(
    Array.isArray(values) && values.length === 100,
    'Each metric needs exactly 100 samples',
  );
  assert.ok(
    values.every((x) => Number.isFinite(x) && x > 0),
    'Invalid sample',
  );
  const sorted = values.toSorted((a, b) => a - b);
  return { count: values.length, p50: sorted[49], p95: sorted[94], max: sorted[99] };
}
export function summarize(data) {
  assert.deepEqual(data.dataset, { workspaces: 10, terminals: 50, tasks: 1000 });
  assert.equal(data.load.background, 10);
  assert.ok(Number.isInteger(data.load.linesEach) && data.load.linesEach >= 20);
  assert.ok(Number.isFinite(data.load.durationMs) && data.load.durationMs > 0);
  const rate = (data.load.linesEach * 1000) / data.load.durationMs;
  assert.ok(Math.abs(rate - 50) <= 1, 'Background rate must be 50 lines per second per PTY');
  assert.ok(
    Array.isArray(data.viewport) &&
      data.viewport.length === 3 &&
      data.viewport.every((v) => Number.isFinite(v) && v > 0),
  );
  assert.ok(typeof data.browser === 'string' && /^[\w ()./;_:+,-]{1,500}$/.test(data.browser));
  const summary = Object.fromEntries(
    Object.entries(thresholds).map(([key, budget]) => {
      const row = stats(data.samples[key]);
      return [key, { ...row, budget, passed: row.p95 <= budget }];
    }),
  );
  return {
    schemaVersion: 1,
    date: new Date().toISOString(),
    environment: {
      system: [platform(), release(), arch()].join(' '),
      cpu: cpus()[0].model,
      threads: cpus().length,
      ramGiB: Math.round(totalmem() / 2 ** 30),
      node: process.version,
      browser: data.browser,
      viewport: data.viewport,
    },
    dataset: data.dataset,
    load: { ...data.load, linesPerSecond: rate },
    summary,
    samples: data.samples,
    passed: Object.values(summary).every((row) => row.passed),
  };
}
function markdown(report) {
  const env = report.environment;
  const lines = [
    '## Termexo workbench · ' + report.date.slice(0, 10),
    '',
    env.system +
      ' · ' +
      env.cpu +
      ' · ' +
      env.threads +
      ' threads · ' +
      env.ramGiB +
      ' GiB · Node ' +
      env.node,
    '',
    env.browser + ' · ' + env.viewport.slice(0, 2).join(' × ') + ' @' + env.viewport[2] + 'x',
    '',
    'Production UI with local simulated PTYs and xterm DOM rendering. Nearest-rank percentiles in ms.',
    '10 workspaces, 50 terminals, 1,000 tasks. 10 background terminals at ' +
      report.load.linesPerSecond.toFixed(1) +
      ' lines/s each.',
    '',
    '| Metric | Samples | P50 | P95 | Max | P95 target | Result |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const [key, row] of Object.entries(report.summary)) {
    lines.push(
      '| ' +
        [
          key === 'open' ? 'Open Work Center' : 'Key to visible echo',
          row.count,
          ...[row.p50, row.p95, row.max].map((v) => v.toFixed(1)),
          row.budget,
          row.passed ? 'Pass' : 'Over budget',
        ].join(' | ') +
        ' |',
    );
  }
  return lines.join('\n') + '\n';
}

async function main() {
  const html = await readFile(join(dist, 'index.html'), 'utf8').catch(() => {
    throw new Error('Production bundle not found. Run npm run build first.');
  });
  assert.match(html, /src="main-[\w-]+\.js"/, 'Use the production build with hashed assets');
  const types = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.json': 'application/json',
    '.webp': 'image/webp',
  };
  let origin,
    child,
    profile,
    timeout,
    settled = false;
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (req.headers.host !== new URL(origin).host) return res.writeHead(403).end();
      const url = new URL(req.url, origin);
      if (
        req.method === 'POST' &&
        url.pathname === '/result' &&
        req.headers.origin === origin &&
        !inspect &&
        !settled
      ) {
        settled = true;
        let text = '';
        try {
          for await (const chunk of req) {
            text += chunk;
            assert.ok(text.length < 32768, 'Invalid payload');
          }
          const data = JSON.parse(text);
          if (data.error) throw new Error(JSON.stringify(data, null, 2));
          const report = summarize(data);
          const md = markdown(report);
          await mkdir(reportPath, { recursive: true });
          await writeFile(
            join(reportPath, 'workbench.json'),
            JSON.stringify(report, null, 2) + '\n',
          );
          await writeFile(join(reportPath, 'workbench.md'), md);
          console.log(md);
          // Hosted runners are noisy. Enforce the full target locally, and fail CI for large regressions.
          const failed = Object.values(report.summary).some(
            (s) => s.p95 > s.budget * (ci ? 1.5 : 1),
          );
          res
            .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(md, () => finish(failed ? 1 : 0));
        } catch (error) {
          console.error(error.message);
          res.writeHead(422).end(error.message, () => finish(1));
        }
        return;
      }
      if (req.method !== 'GET') return res.writeHead(405).end();
      if (url.pathname === '/') {
        const extra =
          '<script src="/workbench-fixture.js"></script>' +
          (inspect ? '' : '<script src="/workbench-samples.js"></script>');
        return res
          .writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "connect-src 'self'; object-src 'none'; frame-ancestors 'none'",
          })
          .end(html.replace('</head>', extra + '</head>'));
      }
      const file = resolve(dist, '.' + url.pathname);
      if (!file.startsWith(dist + sep) || !types[extname(file)]) return res.writeHead(404).end();
      const asset = ['/workbench-fixture.js', '/workbench-samples.js'].includes(url.pathname)
        ? join(scripts, url.pathname)
        : file;
      const payload = await readFile(asset);
      res.writeHead(200, { 'Content-Type': types[extname(file)] }).end(payload);
    } catch {
      res.writeHead(404).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    const url = origin + (inspect ? '/?inspect' : '/');
    console.log('Open this isolated production fixture in a foreground Chrome tab\n' + url);
    process.once('SIGINT', () => finish(130));
    process.once('SIGTERM', () => finish(143));
    if (!inspect)
      timeout = setTimeout(() => {
        console.error('Benchmark timed out');
        finish(1);
      }, 300000);
    if (ci) {
      profile = await mkdtemp(join(tmpdir(), 'termexo-chrome-'));
      child = spawn(
        process.env.CHROME_BIN || 'google-chrome',
        [
          '--headless',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
          '--no-first-run',
          '--user-data-dir=' + profile,
          '--window-size=1440,960',
          url,
        ],
        { stdio: 'ignore', windowsHide: true },
      );
      child.once('error', (error) => {
        console.error(error.message);
        finish(1);
      });
      child.once('exit', () => finish(1));
    }
    process.exitCode = await done;
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    if (profile)
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
