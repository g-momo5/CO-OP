const { withPostgresTransaction } = require('../postgres-transaction');
const { isImportDate, isValidImportedOilQuantity, normalizeInvoiceNumber } = require('./document-import');

const IMPORT_OIL_INVOICE = 'IMPORT_OIL_INVOICE';
const DUPLICATE_INVOICE = 'تم تسجيل فاتورة زيوت بهذا الرقم والتاريخ من قبل.';
const INVOICE_SELECT = `SELECT invoice_number, product_code, oil_type, quantity, purchase_price,
  iva, total_purchase, immediate_discount, martyrs_tax FROM oil_invoices WHERE date = $1`;
const MOVEMENT_SELECT = `SELECT invoice_number, product_code, oil_type, quantity
  FROM oil_movements WHERE date = $1 AND type = 'in'`;
const INVOICE_INSERT = `INSERT INTO oil_invoices (date, invoice_number, product_code, oil_type, quantity,
  purchase_price, iva, total_purchase, immediate_discount, martyrs_tax) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;
const MOVEMENT_INSERT = `INSERT INTO oil_movements (product_code, oil_type, date, type, quantity, invoice_number)
  VALUES ($1, $2, $3, $4, $5, $6)`;

function prepareImportedOilInvoice(invoice) {
  const { date, immediate_discount, martyrs_tax } = invoice;
  const invoice_number = normalizeInvoiceNumber(invoice.invoice_number);
  if (!isImportDate(date) || !invoice_number || !Array.isArray(invoice.oil_items) || !invoice.oil_items.length) {
    throw new Error('أكمل تاريخ الفاتورة ورقمها وتفاصيل الزيوت.');
  }
  const validNumber = (value) => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
  if (![immediate_discount, martyrs_tax].every(validNumber)) throw new Error('راجع الخصم الفورى وضريبة تكريم شهداء.');
  return {
    date, invoice_number, immediate_discount, martyrs_tax,
    oil_items: invoice.oil_items.map(({ product_code, oil_type, quantity, purchase_price, iva }) => {
      const total_purchase = quantity * purchase_price;
      if (!oil_type || !isValidImportedOilQuantity(quantity) || ![purchase_price, iva, total_purchase].every(validNumber) || iva > 100) {
        throw new Error('راجع بيانات سطور فاتورة الزيوت.');
      }
      return { product_code: product_code || null, oil_type, quantity, purchase_price, iva, total_purchase };
    })
  };
}

function matchingInvoiceRows(rows, invoice) {
  return rows.filter((row) => normalizeInvoiceNumber(row.invoice_number) === invoice.invoice_number);
}

function oilInvoiceWrites({ date, invoice_number, immediate_discount, martyrs_tax, oil_items }) {
  return oil_items.flatMap((item) => [
    [INVOICE_INSERT, [date, invoice_number, item.product_code, item.oil_type, item.quantity,
      item.purchase_price, item.iva, item.total_purchase, immediate_discount, martyrs_tax]],
    [MOVEMENT_INSERT, [item.product_code, item.oil_type, date, 'in', item.quantity, invoice_number]]
  ]);
}

function sameRows(rows, expected, fields, integerQuantity = false) {
  const sortedKeys = (items) => items.map((item) => JSON.stringify([
    item.product_code || '', item.oil_type,
    ...fields.map((field) => integerQuantity && field === 'quantity' ? Number(item[field]) : Math.fround(Number(item[field])))
  ])).sort();
  return JSON.stringify(sortedKeys(rows)) === JSON.stringify(sortedKeys(expected));
}

async function writeImportedOilInvoicePostgres(pool, invoice, { allowReplay = false } = {}) {
  return withPostgresTransaction(pool, async ({ query, insert }) => {
    await query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [IMPORT_OIL_INVOICE, `${invoice.date}/${invoice.invoice_number}`]);
    const stored = matchingInvoiceRows(await query(INVOICE_SELECT, [invoice.date]), invoice);
    if (stored.length) {
      if (!allowReplay) throw new Error(DUPLICATE_INVOICE);
      const expected = invoice.oil_items.map((item) => ({
        ...item, immediate_discount: invoice.immediate_discount, martyrs_tax: invoice.martyrs_tax
      }));
      const fields = ['quantity', 'purchase_price', 'iva', 'total_purchase', 'immediate_discount', 'martyrs_tax'];
      const movements = matchingInvoiceRows(await query(MOVEMENT_SELECT, [invoice.date]), invoice);
      if (sameRows(stored, expected, fields, true) && sameRows(movements, expected, ['quantity'])) return true;
      throw new Error(DUPLICATE_INVOICE);
    }
    for (const [sql, params] of oilInvoiceWrites(invoice)) await insert(sql, params);
    return true;
  });
}

function queueImportedOilInvoice(db, invoice) {
  const write = db.sqlite.transaction(() => {
    if (matchingInvoiceRows(db.executeSQLiteQuery(INVOICE_SELECT, [invoice.date]), invoice).length) {
      throw new Error(DUPLICATE_INVOICE);
    }
    for (const [sql, params] of oilInvoiceWrites(invoice)) db.executeSQLiteInsert(sql, params);
    db.sqlite.prepare('INSERT INTO sync_queue (table_name, operation, data, timestamp) VALUES (?, ?, ?, ?)')
      .run('oil_invoices', IMPORT_OIL_INVOICE, JSON.stringify(invoice), Date.now());
    return true;
  });
  return write.immediate();
}

module.exports = {
  IMPORT_OIL_INVOICE, prepareImportedOilInvoice, queueImportedOilInvoice, writeImportedOilInvoicePostgres
};
