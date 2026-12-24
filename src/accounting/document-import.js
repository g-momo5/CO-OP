const { roundMoney } = require('./common');
const { summarizeOilInvoiceAmounts } = require('./invoice-accounting');
const {
  ACCOUNTING_ROW_KEYS,
  DEBIT_DEFAULT_ROWS,
  CREDIT_DEFAULT_ROWS,
  FUEL_WITHDRAWAL_LABEL,
  calculateAccountingTotals,
  getPreviousIncreaseLabel
} = require('./monthly-accounting');

const DOCUMENT_TYPES = { oil: 'oil_invoice', monthly: 'monthly_accounting' };
const MAX_OIL_QUANTITY = 2147483647;
const FUEL_WITHDRAWAL_ROUNDING_CENTS = 100;
const REVIEW_NOTE_PATH = /^([a-z_]+)(?:\.[a-z_]+|\[\d+\])*:\s*\S/;
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function normalizeImportName(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[٠-٩]/g, (digit) => ARABIC_DIGITS.indexOf(digit))
    .replace(/[۰-۹]/g, (digit) => PERSIAN_DIGITS.indexOf(digit))
    .replace(/[\u0640\u064b-\u065f\u200e\u200f]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[ى]/g, 'ي')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function normalizeInvoiceNumber(value) {
  return String(value ?? '').normalize('NFKC').trim()
    .replace(/[٠-٩]/g, (digit) => ARABIC_DIGITS.indexOf(digit))
    .replace(/[۰-۹]/g, (digit) => PERSIAN_DIGITS.indexOf(digit));
}

function isValidImportedOilQuantity(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_OIL_QUANTITY;
}

function isImportDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeOilMovement(row) {
  const quantity = typeof row?.quantity === 'string' && row.quantity.trim()
    ? Number(row.quantity)
    : row?.quantity;
  if (typeof row?.oil_type !== 'string' || !row.oil_type.trim() || !isImportDate(row.date)
      || !['in', 'out', 'audit'].includes(row.type) || !Number.isFinite(quantity)
      || quantity < 0 || (quantity === 0 && row.type !== 'audit')) {
    throw new Error('بيانات حركة المخزن غير صالحة');
  }
  return { ...row, oil_type: row.oil_type.trim(), quantity };
}

function readObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`تنسيق غير صحيح في ${label}`);
  }
  return value;
}

function readRows(value, label, readRow) {
  if (!Array.isArray(value)) throw new Error(`قائمة غير صحيحة في ${label}`);
  return value.map((row, index) => {
    const path = `${label}[${index + 1}]`;
    return readRow(readObject(row, path), path);
  });
}

function readString(value, label) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new Error(`يجب أن يكون ${label} نصاً`);
  return value.trim() || null;
}

function readNumber(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`قيمة رقمية غير صحيحة في ${label}`);
  }
  return value;
}

function readReferenceNumber(value, label) {
  return value === undefined ? undefined : readNumber(value, label);
}

function readDate(value, label) {
  const date = readString(value, label);
  if (date && !isImportDate(date)) throw new Error(`تاريخ غير صحيح في ${label}`);
  return date;
}

function readOilInvoice(document, label) {
  return {
    date: readDate(document.date, `${label}.date`),
    invoice_number: readString(document.invoice_number, `${label}.invoice_number`),
    vat_rate: readNumber(document.vat_rate, `${label}.vat_rate`, { max: 100 }),
    vat_amount: readReferenceNumber(document.vat_amount, `${label}.vat_amount`),
    immediate_discount: readNumber(document.immediate_discount, `${label}.immediate_discount`),
    martyrs_tax: readNumber(document.martyrs_tax, `${label}.martyrs_tax`),
    invoice_total: readReferenceNumber(document.invoice_total, `${label}.invoice_total`),
    oil_items: readRows(document.oil_items, `${label}.oil_items`, (row, path) => ({
      product_name: readString(row.product_name, `${path}.product_name`),
      supplier_code: readString(row.supplier_code, `${path}.supplier_code`),
      coop_product_code: readString(row.coop_product_code, `${path}.coop_product_code`),
      package: readString(row.package, `${path}.package`),
      quantity: readNumber(row.quantity, `${path}.quantity`),
      unit_price_piastres: readNumber(row.unit_price_piastres, `${path}.unit_price_piastres`),
      line_total: readReferenceNumber(row.line_total, `${path}.line_total`)
    }))
  };
}

function readFuelQuantities(rows, label) {
  return readRows(rows, label, (row, path) => ({
    fuel_type: readString(row.fuel_type, `${path}.fuel_type`),
    quantity: readNumber(row.quantity, `${path}.quantity`)
  }));
}

function readMonthlyReport(document, label) {
  const month = readString(document.month_key, `${label}.month_key`);
  if (month && !isImportDate(`${month}-01`)) throw new Error(`شهر غير صحيح في ${label}`);
  const reported = readObject(document.reported || {}, `${label}.reported`);

  const readLedgerRows = (key) => readRows(document[key], `${label}.${key}`, (row, path) => ({
    label: readString(row.label, `${path}.label`),
    amount: readNumber(row.amount, `${path}.amount`, { min: -Number.MAX_SAFE_INTEGER })
  }));
  return {
    month_key: month,
    debit_rows: readLedgerRows('debit_rows'),
    credit_rows: readLedgerRows('credit_rows'),
    withdrawals: readRows(document.withdrawals, `${label}.withdrawals`, (row, path) => ({
      date: readDate(row.date, `${path}.date`),
      invoice_number: readString(row.invoice_number, `${path}.invoice_number`),
      amount: readReferenceNumber(row.amount, `${path}.amount`),
      products: readFuelQuantities(row.products, `${path}.products`)
    })),
    reported: {
      debit_total: readReferenceNumber(reported.debit_total, `${label}.reported.debit_total`),
      credit_total: readReferenceNumber(reported.credit_total, `${label}.reported.credit_total`),
      increase: readReferenceNumber(reported.increase, `${label}.reported.increase`),
      deficit: readReferenceNumber(reported.deficit, `${label}.reported.deficit`),
      cash_and_cheques: readReferenceNumber(reported.cash_and_cheques, `${label}.reported.cash_and_cheques`),
      delivery_deposits: readReferenceNumber(reported.delivery_deposits, `${label}.reported.delivery_deposits`),
      fuel_quantities: readFuelQuantities(reported.fuel_quantities ?? [], `${label}.reported.fuel_quantities`)
    }
  };
}

function parseDocumentImport(text) {
  let contents;
  try {
    contents = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch (_error) {
    throw new Error('تعذر قراءة الملف. اختر ملف JSON صالحاً من ChatGPT.');
  }

  const manifest = readObject(contents, 'الملف');
  if (manifest.schema_version !== 1) throw new Error('إصدار ملف الاستيراد غير مدعوم.');
  const documents = readRows(manifest.documents, 'documents', (document, label) => {
    let data;
    if (document.type === DOCUMENT_TYPES.oil) data = readOilInvoice(document, label);
    else if (document.type === DOCUMENT_TYPES.monthly) data = readMonthlyReport(document, label);
    else throw new Error(`نوع المستند غير مدعوم في ${label}`);
    const notes = document.notes ?? [];
    if (!Array.isArray(notes)) throw new Error(`قائمة غير صحيحة في ${label}.notes`);
    return {
      type: document.type,
      ...data,
      notes: notes.map((note) => readString(note, `${label}.notes`)).filter((note) => {
        const field = note?.match(REVIEW_NOTE_PATH)?.[1];
        return field && Object.hasOwn(data, field);
      })
    };
  });
  if (!documents.length) throw new Error('ملف الاستيراد لا يحتوي على مستندات.');
  return documents;
}

function findOilImportProduct(item, products) {
  if (item.coop_product_code) {
    const matches = products.filter((product) => product.product_code === item.coop_product_code);
    return matches.length === 1 ? matches[0] : null;
  }
  const name = normalizeImportName(item.product_name);
  const packaging = normalizeImportName(item.package);
  if (!name) return null;
  const names = products.map((product) => ({ product, name: normalizeImportName(product.oil_type) }));
  if (packaging) {
    const matches = names.filter((entry) => entry.name === name + packaging || entry.name === packaging + name);
    if (matches.length) return matches.length === 1 ? matches[0].product : null;
  }
  const candidates = names.filter((entry) => entry.name.includes(name));
  return candidates.length === 1 && candidates[0].name === name ? candidates[0].product : null;
}

function invoiceAlreadyExists(invoice, existingRows) {
  const number = normalizeInvoiceNumber(invoice.invoice_number);
  return Boolean(number && invoice.date && existingRows.some((row) => {
    const date = row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date || '').slice(0, 10);
    return normalizeInvoiceNumber(row.invoice_number) === number && date === invoice.date;
  }));
}

function moneyMismatch(value, printed, toleranceCents = 1) {
  const cents = (amount) => Math.round(roundMoney(amount) * 100);
  return Number.isFinite(printed) && Math.abs(cents(value) - cents(printed)) > toleranceCents;
}

function checkOilImportAmounts(invoice, source) {
  const warnings = [];
  const items = invoice.oil_items;
  items.forEach((item, index) => {
    const printed = source.oil_items[item.source_index ?? index]?.line_total ?? null;
    if (moneyMismatch(item.total_purchase, printed)) {
      warnings.push(`قيمة السطر ${index + 1} تختلف عن القيمة المطبوعة.`);
    }
  });
  const totals = summarizeOilInvoiceAmounts({
    subtotal: items.reduce((sum, item) => sum + item.total_purchase, 0),
    immediateDiscount: invoice.immediate_discount,
    martyrsTax: invoice.martyrs_tax,
    ivaValues: items.map((item) => item.iva)
  });
  if (moneyMismatch(totals.value_added_tax, source.vat_amount)) warnings.push('الضريبة المحسوبة تختلف عن الضريبة المطبوعة.');
  if (moneyMismatch(totals.invoice_total, source.invoice_total)) warnings.push('إجمالي الفاتورة المحسوب يختلف عن الإجمالي المطبوع.');
  return warnings;
}

function buildImportedAccountingSide(rows, side, currentRows = [], { monthKey, savedPreviousIncrease = null } = {}) {
  const isCredit = side === 'credit';
  const definitions = isCredit ? CREDIT_DEFAULT_ROWS : DEBIT_DEFAULT_ROWS;
  const usedKeys = new Set();
  const imported = rows.map((row) => {
    const label = normalizeImportName(row.label);
    const previousIncrease = isCredit && label.startsWith(normalizeImportName('زيادة محاسبة'));
    const known = definitions.find((definition) => label === normalizeImportName(definition.label))
      || currentRows.find((candidate) => candidate.row_key && label && label === normalizeImportName(candidate.label));
    let key = previousIncrease ? ACCOUNTING_ROW_KEYS.CREDIT_PREVIOUS_INCREASE : known?.row_key || '';
    if (usedKeys.has(key)) key = '';
    if (key) usedKeys.add(key);
    const isCarry = key === ACCOUNTING_ROW_KEYS.CREDIT_PREVIOUS_INCREASE;
    return {
      row_key: key,
      label: row.label || '',
      amount: row.amount ?? (isCarry ? savedPreviousIncrease ?? '' : ''),
      fixed: Boolean(key),
      locked: key === ACCOUNTING_ROW_KEYS.DEBIT_FUEL_WITHDRAWALS || isCarry,
      auto: isCarry,
      manual_previous_increase: isCarry && row.amount != null,
      imported: true
    };
  });
  if (isCredit && !usedKeys.has(ACCOUNTING_ROW_KEYS.CREDIT_PREVIOUS_INCREASE)) {
    const previous = currentRows.find((row) => row.row_key === ACCOUNTING_ROW_KEYS.CREDIT_PREVIOUS_INCREASE);
    if (savedPreviousIncrease !== null) {
      imported.push({
        ...previous,
        row_key: ACCOUNTING_ROW_KEYS.CREDIT_PREVIOUS_INCREASE,
        label: previous?.label || getPreviousIncreaseLabel(monthKey),
        amount: savedPreviousIncrease,
        fixed: true,
        locked: true,
        auto: true,
        manual_previous_increase: false,
        imported: true
      });
    } else if (previous) {
      imported.push(previous);
    }
  }
  return imported;
}

function prepareMonthlyWithdrawals(source, products) {
  const seen = new Map();
  const rows = [];
  const warnings = [];
  const amounts = [];
  for (const withdrawal of source.withdrawals) {
    const number = normalizeInvoiceNumber(withdrawal.invoice_number);
    const key = withdrawal.date && number ? `${withdrawal.date}/${number}` : '';
    const quantities = withdrawal.products.map(({ fuel_type, quantity }) => `${normalizeImportName(fuel_type)}:${quantity}`).sort();
    const fingerprint = JSON.stringify([withdrawal.amount, quantities]);
    if (key) {
      const previous = seen.get(key) || new Set();
      if (previous.has(fingerprint)) continue;
      if (previous.size) warnings.push(`توجد سطور شحن مختلفة للفاتورة ${number} في ${withdrawal.date}.`);
      previous.add(fingerprint);
      seen.set(key, previous);
    }
    if (!key) warnings.push('توجد شحنة لم يُقرأ تاريخها أو رقم فاتورتها.');
    amounts.push(withdrawal.amount);
    withdrawal.products.filter((item) => item.quantity !== 0).forEach((item) => {
      const name = normalizeImportName(item.fuel_type);
      const matches = products.filter((product) => name && name === normalizeImportName(product.fuel_type));
      const product = matches.length === 1 ? matches[0] : null;
      rows.push({
        date: withdrawal.date || '',
        product_code: product?.product_code || null,
        fuel_type: product?.fuel_type || '',
        quantity: item.quantity ?? '',
        purchase_price: '',
        import_reference: [item.fuel_type, number].filter(Boolean).join(' · ') || 'بيانات الشحنة غير مكتملة'
      });
    });
  }
  const printedWithdrawalTotal = source.debit_rows.find((row) =>
    normalizeImportName(row.label) === normalizeImportName(FUEL_WITHDRAWAL_LABEL)
  )?.amount ?? null;
  if (amounts.length && amounts.every(Number.isFinite)
    && moneyMismatch(amounts.reduce((sum, amount) => sum + amount, 0), printedWithdrawalTotal, FUEL_WITHDRAWAL_ROUNDING_CENTS)) {
    warnings.push('مجموع قيم فواتير الوقود يختلف عن جملة مسحوبات المواد البترولية في الملخص.');
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { rows, warnings: [...new Set(warnings)] };
}

function checkMonthlyImportTotals(data, source) {
  const reported = source.reported;
  const totals = calculateAccountingTotals(data);
  const warnings = [];
  if (moneyMismatch(totals.debit_total, reported.debit_total)) warnings.push('إجمالي الجانب المدين يختلف عن المطبوع.');
  if (moneyMismatch(totals.credit_total, reported.credit_total)) warnings.push('إجمالي الجانب الدائن يختلف عن المطبوع.');
  if (reported.increase != null || reported.deficit != null) {
    const balance = (reported.increase ?? 0) - (reported.deficit ?? 0);
    if (moneyMismatch(totals.accounting_increase, balance)) warnings.push('فرق المحاسبة يختلف عن المطبوع.');
  }
  const checkCredit = (key, printed, label) => {
    if (printed == null) return;
    const amount = data.credit_rows.find((row) => row.row_key === key)?.amount;
    if (moneyMismatch(amount ?? 0, printed)) warnings.push(`مبلغ ${label} يختلف عن بيان التسديدات.`);
  };
  checkCredit(ACCOUNTING_ROW_KEYS.CREDIT_FUEL_CASH, reported.cash_and_cheques, 'النقدية والشيكات');
  checkCredit(ACCOUNTING_ROW_KEYS.CREDIT_DELIVERY_DEPOSITS, reported.delivery_deposits, 'حوافظ التسليمات');

  const quantities = new Map();
  (data.fuel_purchase_rows || []).forEach((row) => {
    const key = normalizeImportName(row.fuel_type);
    quantities.set(key, (quantities.get(key) || 0) + Number(row.quantity || 0));
  });
  reported.fuel_quantities.forEach(({ fuel_type, quantity }) => {
    const sum = quantities.get(normalizeImportName(fuel_type)) || 0;
    if (fuel_type && quantity !== null && Math.abs(sum - quantity) > 0.001) {
      warnings.push(`إجمالي كمية ${fuel_type} يختلف عن إجمالي الشحن المطبوع.`);
    }
  });
  return warnings;
}

module.exports = {
  DOCUMENT_TYPES,
  buildImportedAccountingSide,
  checkMonthlyImportTotals,
  checkOilImportAmounts,
  findOilImportProduct,
  invoiceAlreadyExists,
  isImportDate,
  isValidImportedOilQuantity,
  normalizeInvoiceNumber,
  normalizeOilMovement,
  parseDocumentImport,
  prepareMonthlyWithdrawals
};
