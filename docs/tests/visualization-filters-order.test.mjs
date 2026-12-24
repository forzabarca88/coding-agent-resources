// End-to-end coverage for structured notes filters and median-based model
// ordering. These tests boot the real page script with a small evaluation
// table, then inspect the rendered charts and drive the real controls.
//
// Run with: node --test 'docs/tests/*.test.mjs'

import test from 'node:test';
import assert from 'node:assert/strict';
import { bootVizPage as boot, settle } from './viz-harness.mjs';

const HEADER = `| Model | Notes | Duration | Total Context Used | Turns | Limit | Exceeded | Exit | Passed Tests | Failed Tests | Date |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`;

function run(model, tokens, turns, notes, exit = '0') {
  return { model, tokens, turns, notes, exit };
}

function resultsMarkdown(rows) {
  const body = rows.map((r) => `| ${r.model} | ${r.notes} | 1m | ${r.tokens} | ${r.turns} | 1000 | No | ${r.exit} | ${r.exit === '0' ? 1 : 0} | ${r.exit === '0' ? 0 : 1} | 2025-01-01 |`).join('\n');
  return `# Evaluation Results (Local)\n\n${HEADER}\n${body}\n`;
}

async function pageWith(rows) {
  const page = boot({
    'data/eval-results-provider.md': '',
    'data/eval-results-local.md': resultsMarkdown(rows),
  });
  await settle(100);
  return page;
}

function breakdownRows(page) {
  return [...page.el('brk-chart').innerHTML.matchAll(/<svg class="brk-row"[^>]+>/g)].map((match) => {
    const tag = match[0];
    const attr = (name) => {
      const m = new RegExp(name + '="([^"]*)"').exec(tag);
      return m ? m[1] : null;
    };
    return { model: attr('data-model'), median: attr('data-median'), rank: attr('data-rank') };
  });
}

function count(html, className) {
  return (html.match(new RegExp('class="' + className + '"', 'g')) || []).length;
}

async function chooseNoteFilter(page, key, value) {
  page.el('note-key').value = key;
  page.el('note-key').dispatchEvent(new Event('change'));
  page.el('note-value').value = value;
  page.el('note-add').dispatchEvent(new Event('click'));
  await settle();
}

function clickNoteChip(page, key, value) {
  const chip = {
    getAttribute(name) {
      if (name === 'data-note-key') return key;
      if (name === 'data-note-value') return value;
      return null;
    },
  };
  page.el('note-filter-chips').dispatchEvent({
    type: 'click',
    target: { closest() { return chip; } },
  });
}

test('Runs by Model sorts by successful median and follows the metric toggle', async () => {
  const page = await pageWith([
    run('alpha', 100, 30, 'thinking: low'),
    run('alpha', 300, 10, 'thinking: medium'),
    run('alpha', 1, 1, 'thinking: low', '1'), // must not skew alpha's median
    run('beta', 200, 5, 'thinking: low'),
    run('beta', 400, 15, 'thinking: medium'),
    run('gamma', 1, 1, 'thinking: low', '1'), // failed-only models rank last
  ]);

  assert.deepEqual(breakdownRows(page), [
    { model: 'alpha', median: '200', rank: '1' },
    { model: 'beta', median: '300', rank: '2' },
    { model: 'gamma', median: '', rank: '3' },
  ]);
  assert.match(page.el('brk-chart').innerHTML, /median 200 tokens/);
  assert.match(page.el('brk-status').textContent, /sorted by median successful context used \(tokens\), lowest first/);

  page.metric('turns').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(breakdownRows(page), [
    { model: 'beta', median: '10', rank: '1' },
    { model: 'alpha', median: '20', rank: '2' },
    { model: 'gamma', median: '', rank: '3' },
  ]);
  assert.match(page.el('brk-chart').innerHTML, /median 10 turns/);
  assert.match(page.el('brk-status').textContent, /sorted by median successful turns/);
});

test('notes key/value filters are normalized, composable, and retain matching failures', async () => {
  const page = await pageWith([
    run('alpha', 100, 10, 'Model quant: Q4_K_M, KV quant: None, thinking: low'),
    run('alpha', 300, 30, 'thinking: medium, thinking loop'),
    run('beta', 200, 20, 'thinking: low'),
    run('beta', 400, 40, 'Thinking:   LOW'),
    run('delta', 50, 5, 'thinking loop'), // free-form text is not a key/value pair
    run('gamma', 1, 1, 'thinking: low', '1'),
  ]);

  assert.match(page.el('note-key').innerHTML, /value="thinking"/);
  assert.match(page.el('note-key').innerHTML, /value="model quant"/);
  assert.deepEqual(breakdownRows(page).map((r) => r.model), ['delta', 'alpha', 'beta', 'gamma']);

  await chooseNoteFilter(page, 'thinking', 'low');
  assert.match(page.summary.textContent, /Showing 3 of 3 successful runs/);
  assert.match(page.summary.textContent, /Notes: thinking: low\./);
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 3);
  // Three matching successful runs plus gamma's matching failed run.
  assert.equal(count(page.el('brk-chart').innerHTML, 'brk-mark'), 4);
  assert.deepEqual(breakdownRows(page).map((r) => r.model), ['alpha', 'beta', 'gamma']);
  assert.match(page.el('note-filter-chips').innerHTML, /thinking: low/);

  // Filters with different keys compose with AND semantics.
  await chooseNoteFilter(page, 'model quant', 'Q4_K_M');
  assert.match(page.summary.textContent, /Showing 1 of 1 successful runs/);
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 1);
  assert.equal(count(page.el('brk-chart').innerHTML, 'brk-mark'), 1);
  assert.match(page.el('note-filter-chips').innerHTML, /Model quant: Q4_K_M/);
  clickNoteChip(page, 'model quant', 'Q4_K_M');
  await settle();
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 3);

  // Adding another value for the same key keeps both values active and
  // combines them with OR. The free-form-only delta run stays excluded.
  await chooseNoteFilter(page, 'thinking', 'medium');
  assert.match(page.summary.textContent, /Showing 4 of 4 successful runs/);
  assert.match(page.summary.textContent, /Notes: thinking: low OR medium/);
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 4);
  assert.match(page.el('note-filter-chips').innerHTML, /thinking: low/);
  assert.match(page.el('note-filter-chips').innerHTML, /thinking: medium/);

  clickNoteChip(page, 'thinking', 'low');
  await settle();
  assert.match(page.summary.textContent, /Showing 1 of 1 successful runs/);
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 1);
  assert.doesNotMatch(page.el('note-filter-chips').innerHTML, /thinking: low/);

  clickNoteChip(page, 'thinking', 'medium');
  await settle();
  assert.equal(page.el('note-filter-chips').innerHTML, '');
  assert.equal(page.el('note-filter-clear').hidden, true);
  assert.match(page.summary.textContent, /Showing 5 of 5 successful runs/);
});

test('same-key values OR together while different keys AND together', async () => {
  const page = await pageWith([
    run('alpha', 100, 10, 'thinking: max, Model quant: Q4_K_M'),
    run('beta', 200, 20, 'thinking: xhigh, Model quant: Q4_K_M'),
    run('gamma', 300, 30, 'thinking: high, Model quant: Q8_0'),
    run('delta', 400, 40, 'thinking: max, Model quant: Q8_0'),
  ]);

  await chooseNoteFilter(page, 'thinking', 'max');
  await chooseNoteFilter(page, 'thinking', 'xhigh');
  assert.match(page.summary.textContent, /Showing 3 of 3 successful runs/);
  assert.match(page.summary.textContent, /Notes: thinking: max OR xhigh/);

  await chooseNoteFilter(page, 'model quant', 'Q8_0');
  assert.match(page.summary.textContent, /Showing 1 of 1 successful runs/);
  assert.match(page.summary.textContent, /Notes: thinking: max OR xhigh; Model quant: Q8_0/);
  assert.match(page.el('note-filter-chips').innerHTML, /thinking: max/);
  assert.match(page.el('note-filter-chips').innerHTML, /thinking: xhigh/);
  assert.match(page.el('note-filter-chips').innerHTML, /Model quant: Q8_0/);
});

test('a notes filter with only failed matches keeps the breakdown visible', async () => {
  const page = await pageWith([
    run('alpha', 100, 10, 'thinking: medium'),
    run('gamma', 1, 1, 'thinking: low', '1'),
  ]);

  await chooseNoteFilter(page, 'thinking', 'low');
  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 0);
  assert.equal(count(page.el('brk-chart').innerHTML, 'brk-mark'), 1);
  assert.match(page.summary.textContent, /Showing 0 of 0 successful runs/);
  assert.match(page.summary.textContent, /Notes: thinking: low/);
  assert.match(page.el('brk-status').textContent, /1 run across 1 model \(0 success, 1 failed\)/);
});

test('wildcard search recognizes canonical thinking:low without matching thinking loop', async () => {
  const page = await pageWith([
    run('alpha', 100, 10, 'thinking: low'),
    run('alpha', 300, 30, 'thinking: medium, thinking loop'),
    run('beta', 200, 20, 'thinking: low'),
    run('delta', 50, 5, 'thinking loop'),
  ]);

  page.searchInput.value = 'thinking:low';
  page.searchInput.dispatchEvent(new Event('input'));
  await settle();

  assert.equal(count(page.el('viz-chart').innerHTML, 'pt'), 2);
  assert.match(page.summary.textContent, /Showing 2 of 4 successful runs/);
  assert.match(page.summary.textContent, /2 of 3 models have runs matching "thinking:low"/);
});
