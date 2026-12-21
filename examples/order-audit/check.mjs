// A synthetic report for a pair of coding agents to investigate together.
// Run with Node.js. This example needs no packages or network access.
const [scenario = 'paid', ...extra] = process.argv.slice(2);
if (extra.length || !['paid', 'ordered', 'duplicate', 'balanced'].includes(scenario)) {
  console.error('Usage: node check.mjs [paid|ordered|duplicate|balanced]');
  process.exitCode = 2;
} else {
  const orders = Array.from({ length: 37 }, (_, i) => ({
    id: i + 1,
    ordered: '2026-02-28T23:59:00Z',
    paid: '2026-03-01T00:00:00Z'
  }));
  // All fixture timestamps have the same UTC format. Payment date is the rule.
  const field = scenario === 'ordered' ? 'ordered' : 'paid';
  const month = (key) => orders.filter(order => order[field].startsWith(key)).map(order => order.id);
  const feb = month('2026-02-');
  const mar = month('2026-03-');
  if (scenario === 'duplicate') {
    // Simulate a broken export. The row count stays the same.
    mar[mar.indexOf(19)] = 18;
  } else if (scenario === 'balanced') {
    // One ID increases by one and the other decreases by one.
    mar[mar.indexOf(18)] = 19;
    mar[mar.indexOf(21)] = 20;
  }

  const expected = orders.map(order => order.id);
  const counts = new Map();
  for (const id of mar) counts.set(id, (counts.get(id) ?? 0) + 1);
  const missing = expected.filter(id => !counts.has(id));
  const repeated = [...counts.keys()].filter(id => counts.get(id) > 1);
  const correct = feb.length === 0 && mar.length === expected.length && !missing.length;

  console.log(`February: ${feb.length} | March: ${mar.length} | Expected in March: ${expected.length}`);
  if (scenario === 'balanced') {
    const sum = ids => ids.reduce((total, id) => total + id, 0);
    console.log(`ID sums: ${sum(mar)} | Expected: ${sum(expected)}`);
  }
  if (missing.length) console.log('Missing in March:', missing.join(', '));
  if (repeated.length) console.log('Repeated in March:', repeated.join(', '));
  console.log(correct ? 'PASS: each order appears once in March.' : 'FAIL: check the dates and IDs.');
  process.exitCode = correct ? 0 : 1;
}
