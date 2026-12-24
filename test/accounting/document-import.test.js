const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {
  DOCUMENT_TYPES,
  buildImportedAccountingSide,
  checkMonthlyImportTotals,
  checkOilImportAmounts,
  findOilImportProduct,
  invoiceAlreadyExists,
  normalizeOilMovement,
  parseDocumentImport,
  prepareMonthlyWithdrawals
} = require('../../src/accounting/document-import');
const { buildAccountingDocumentData } = require('../../src/accounting/monthly-accounting');

const instructions = readFileSync(path.join(__dirname, '../../docs/istruzioni-progetto-chatgpt-coop.txt'), 'utf8');
const example = instructions.slice(instructions.indexOf('\n{'));
const [oil, report] = parseDocumentImport(example);

test('inventory backups accept legacy oil movements and validate dates and quantities', () => {
  const movement = { oil_type: 'زيت', type: 'out', date: '2026-03-01', quantity: '2.5' };
  assert.equal(normalizeOilMovement(movement).quantity, 2.5);
  assert.equal(normalizeOilMovement({ ...movement, type: 'audit', quantity: 0 }).quantity, 0);
  assert.throws(() => normalizeOilMovement({ ...movement, date: '2026-02-29' }));
  for (const quantity of [0, -1, null, true, ' ', '12abc']) {
    assert.throws(() => normalizeOilMovement({ ...movement, quantity }));
  }
});

test('accepts both document types in the exact example given to ChatGPT', () => {
  const [oilInput, reportInput] = JSON.parse(example).documents;
  assert.equal(oil.type, DOCUMENT_TYPES.oil);
  assert.equal(oil.invoice_number, '001234');
  assert.equal(oil.oil_items[0].supplier_code, '012345');
  assert.equal(report.type, DOCUMENT_TYPES.monthly);
  assert.equal(report.month_key, '2026-11');
  assert.equal(Object.hasOwn(oilInput, 'vat_amount'), false);
  assert.equal(Object.hasOwn(oilInput, 'invoice_total'), false);
  assert.equal(Object.hasOwn(oilInput.oil_items[0], 'line_total'), false);
  assert.equal(Object.hasOwn(reportInput.withdrawals[0], 'amount'), false);
  assert.equal(reportInput.credit_rows[2].amount, 200);
  assert.equal(Object.hasOwn(reportInput, 'reported'), false);
  assert.equal(oil.vat_amount, undefined);
  assert.equal(oil.invoice_total, undefined);
  assert.equal(oil.oil_items[0].line_total, undefined);
  assert.equal(report.reported.debit_total, undefined);
  assert.equal(report.reported.credit_total, undefined);
});

test('rejects invalid files, corrupted monetary values and impossible calendar dates', () => {
  assert.throws(() => parseDocumentImport('not JSON'));
  assert.throws(() => parseDocumentImport(JSON.stringify({ schema_version: 2, documents: [oil] })));
  assert.throws(() => parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{ ...oil, vat_amount: '68,60' }] })));
  assert.throws(() => parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{ ...oil, date: '2026-02-29' }] })));
  assert.throws(() => parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [] })));
  assert.equal(parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{ ...oil, vat_amount: null }] }))[0].vat_amount, null);
});

test('ignores legacy pagination and keeps review notes that refer to imported data', () => {
  const amountNote = 'credit_rows[2].amount: verifica la cifra decimale.';
  const [document] = parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{
    ...report,
    pages: { expected: 2, seen: [3] },
    notes: [
      'Verifica i numeri delle pagine.',
      'pages.seen: verifica i numeri delle pagine.',
      amountNote
    ]
  }] }));
  assert.equal(Object.hasOwn(document, 'pages'), false);
  assert.deepEqual(document.notes, [amountNote]);
  assert.deepEqual(prepareMonthlyWithdrawals(document, []).warnings, []);
});

test('uses the indicated oil packaging and leaves an ambiguous name unresolved', () => {
  const products = [
    { product_code: 'oil_1', oil_type: 'زيت مثال ٢٠ لتر' },
    { product_code: 'oil_2', oil_type: 'زيت مثال ١٦ لتر' },
    { product_code: 'oil_3', oil_type: 'زيت مثال' }
  ];
  assert.equal(findOilImportProduct(oil.oil_items[0], products).product_code, 'oil_2');
  assert.equal(findOilImportProduct({ ...oil.oil_items[0], package: null }, products), null);
  assert.ok(invoiceAlreadyExists(oil, [{ date: '2026-11-25T00:00:00.000Z', invoice_number: '٠٠١٢٣٤' }]));
  assert.ok(!invoiceAlreadyExists(oil, [{ date: '2026-11-24', invoice_number: '001234' }]));
});

test('selects the exact CO-OP code when the name on the invoice differs', () => {
  const [invoice] = parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{
    ...oil,
    oil_items: [{
      ...oil.oil_items[0], product_name: 'CH هيدروليك ٦٨', coop_product_code: 'oil_29', supplier_code: '643548'
    }]
  }] }));
  const [line] = invoice.oil_items;
  const products = [{ product_code: 'oil_29', oil_type: 'HYDRAULIC 68' }];
  assert.equal(line.product_name, 'CH هيدروليك ٦٨');
  assert.equal(findOilImportProduct(line, products), products[0]);
  assert.equal(findOilImportProduct({ ...line, coop_product_code: 'missing' }, products), null);
});

test('checks oil prices in piastres against the printed lines, VAT and invoice amount', () => {
  const lines = oil.oil_items.map((row) => ({
    quantity: row.quantity,
    purchase_price: row.unit_price_piastres / 100,
    total_purchase: row.quantity * row.unit_price_piastres / 100,
    iva: oil.vat_rate
  }));
  const invoice = { ...oil, oil_items: lines };
  const [legacyOil] = parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{
    ...oil,
    vat_amount: 68.6,
    invoice_total: 559.1,
    oil_items: [{ ...oil.oil_items[0], line_total: 500 }]
  }] }));
  assert.deepEqual(checkOilImportAmounts(invoice, oil), []);
  assert.deepEqual(checkOilImportAmounts(invoice, legacyOil), []);
  assert.equal(checkOilImportAmounts({ ...invoice, oil_items: [{ ...lines[0], total_purchase: 600 }] }, legacyOil).length, 3);
});

test('deduplicates photographed shipment rows, orders them by date and reports conflicting rows', () => {
  const row = { ...report.withdrawals[0], amount: 2100 };
  const previousDate = { ...row, date: '2026-11-05', invoice_number: '008001' };
  const conflicting = { ...row, amount: 2200 };
  const { rows, warnings } = prepareMonthlyWithdrawals({
    ...report,
    withdrawals: [row, previousDate, conflicting, { ...row, invoice_number: '٠٠٨٧٦٥' }]
  }, [{ product_code: 'fuel_92', fuel_type: 'بنزين 92' }]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].date, '2026-11-05');
  assert.ok(rows.every((item) => item.product_code === 'fuel_92' && item.purchase_price === ''));
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /008765/);
  assert.match(warnings[1], /مجموع قيم فواتير الوقود/);
});

test('accepts rounding up to one Egyptian pound between printed fuel invoice amounts and the monthly summary', () => {
  const shipment = report.withdrawals[0];
  const prepare = (amount) => prepareMonthlyWithdrawals({
    ...report,
    withdrawals: [{ ...shipment, amount }, { ...shipment, amount }]
  }, []);
  assert.deepEqual(prepare(2099).warnings, []);
  assert.deepEqual(prepare(2101).warnings, []);
  assert.match(prepare(2098.99).warnings[0], /مجموع قيم فواتير الوقود/);
  assert.match(prepare(2101.01).warnings[0], /مجموع قيم فواتير الوقود/);
  assert.deepEqual(prepare(null).warnings, []);
});

test('retains the reported carry in ordinary monthly accounting and checks quantities and payment totals', () => {
  const { rows } = prepareMonthlyWithdrawals(report, [{ product_code: 'fuel_92', fuel_type: 'بنزين ٩٢' }]);
  const data = buildAccountingDocumentData({
    month_key: report.month_key,
    debit_rows: buildImportedAccountingSide(report.debit_rows, 'debit'),
    credit_rows: buildImportedAccountingSide(report.credit_rows, 'credit'),
    fuel_purchase_rows: rows.map((row) => ({ ...row, purchase_price: 20 }))
  }, { previousIncrease: 700 });
  const previous = data.credit_rows.find((row) => row.row_key === 'credit_previous_increase');
  assert.equal(previous.amount, 200);
  assert.equal(previous.manual_previous_increase, true);
  assert.equal(data.fuel_purchase_total, 1990);
  assert.equal(data.cash_insurance, 110);
  assert.deepEqual(checkMonthlyImportTotals(data, report), []);
  const [legacyReport] = parseDocumentImport(JSON.stringify({ schema_version: 1, documents: [{
    ...report,
    reported: {
      debit_total: 2659.1,
      credit_total: 2800,
      increase: 140.9,
      deficit: 0,
      cash_and_cheques: 2200,
      delivery_deposits: 400,
      fuel_quantities: [{ fuel_type: 'بنزين ٩٢', quantity: 100 }]
    }
  }] }));
  assert.deepEqual(checkMonthlyImportTotals(data, legacyReport), []);
  assert.equal(checkMonthlyImportTotals({ ...data, fuel_purchase_rows: [] }, legacyReport).length, 1);
});

test('fills a missing or unreadable carry from the previous finalized month, retaining its sign and zero', () => {
  const carryKey = 'credit_previous_increase';
  const printed = report.credit_rows.find((row) => row.label.startsWith('زيادة محاسبة'));
  const others = report.credit_rows.filter((row) => row !== printed);
  const missingAmount = [...others, { label: printed.label }];
  const oldPreview = [{ row_key: carryKey, label: printed.label, amount: 0, manual_previous_increase: true }];
  const readCarry = (rows, savedPreviousIncrease) => buildImportedAccountingSide(rows, 'credit', oldPreview, {
    monthKey: report.month_key, savedPreviousIncrease
  }).find((row) => row.row_key === carryKey);

  const recovered = readCarry(missingAmount, 860.13);
  assert.equal(recovered.amount, 860.13);
  assert.equal(recovered.manual_previous_increase, false);
  assert.equal(readCarry(others, -15.75).amount, -15.75);
  assert.equal(readCarry(others, 0).amount, 0);
  assert.equal(readCarry(report.credit_rows, 860.13).amount, 200);
  assert.equal(readCarry(report.credit_rows, null).amount, 200);
  assert.equal(readCarry(missingAmount, null).amount, '');
  const saved = buildAccountingDocumentData({ month_key: report.month_key, credit_rows: [recovered] }, { previousIncrease: 860.13 });
  assert.equal(saved.credit_rows.find((row) => row.row_key === carryKey).amount, 860.13);
});
