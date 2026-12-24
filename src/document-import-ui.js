const { DOCUMENT_TYPES, parseDocumentImport } = require('./accounting/document-import');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const TITLES = {
  [DOCUMENT_TYPES.oil]: 'فاتورة زيوت',
  [DOCUMENT_TYPES.monthly]: 'المحاسبة الشهرية'
};

function renderDocumentImportReview(container, review) {
  container.replaceChildren();
  container.hidden = !review;
  if (!review) return;

  const header = document.createElement('div');
  header.className = 'document-import-header';
  const title = document.createElement('strong');
  title.textContent = 'معاينة الاستيراد قبل الحفظ';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-secondary';
  cancel.textContent = 'إلغاء المعاينة';
  cancel.addEventListener('click', review.cancel);
  header.append(title, cancel);
  container.append(header);

  for (const [messages, className] of [
    [review.errors, 'document-import-errors'],
    [review.warnings, 'document-import-warnings']
  ]) {
    if (!messages?.length) continue;
    const list = document.createElement('ul');
    list.className = className;
    for (const message of messages) {
      const item = document.createElement('li');
      item.textContent = message;
      list.append(item);
    }
    container.append(list);
  }
}

function bindDocumentImportPicker(openPreview) {
  const dialog = document.getElementById('document-import-dialog');
  const title = document.getElementById('document-import-title');
  const choose = document.getElementById('document-import-choose');
  const fileInput = document.getElementById('document-import-file');
  const error = document.getElementById('document-import-error');
  const list = document.getElementById('document-import-list');
  const fileLabel = document.getElementById('document-import-name');
  const close = document.getElementById('document-import-close');
  const saved = new WeakSet();
  let selectedType;
  let documents = [];
  let fileName = '';
  let busy = false;

  function setBusy(value) {
    busy = value;
    close.disabled = value;
    choose.disabled = value;
    list.querySelectorAll('button').forEach((button) => {
      button.disabled = value;
    });
  }

  function render() {
    fileLabel.textContent = fileName;
    title.textContent = `استيراد ملف ChatGPT · ${TITLES[selectedType]}`;
    list.replaceChildren();
    const matching = documents.filter((entry) => entry.type === selectedType);
    if (documents.length && !matching.length) {
      list.textContent = 'لا توجد مستندات من هذا النوع في الملف. افتح الاستيراد من الشاشة المناسبة أو اختر ملفاً آخر.';
    }
    for (const entry of matching) {
      const row = document.createElement('div');
      row.className = 'document-import-entry';
      const label = document.createElement('span');
      label.textContent = entry.type === DOCUMENT_TYPES.oil
        ? [entry.invoice_number || 'رقم غير مقروء', entry.date || 'تاريخ غير مقروء'].join(' · ')
        : (entry.month_key || 'شهر غير مقروء');
      const button = document.createElement('button');
      button.className = 'btn btn-primary';
      button.type = 'button';
      button.textContent = saved.has(entry) ? 'تم الحفظ' : 'مراجعة';
      button.disabled = saved.has(entry);
      button.addEventListener('click', async () => {
        if (busy) return;
        error.textContent = '';
        setBusy(true);
        try {
          await openPreview(entry);
          dialog.close();
        } catch (issue) {
          error.textContent = issue.message || 'تعذر فتح المعاينة.';
        } finally {
          setBusy(false);
          render();
        }
      });
      row.append(label, button);
      list.append(row);
    }
  }

  document.querySelectorAll('[data-document-import]').forEach((button) => {
    button.addEventListener('click', () => {
      selectedType = button.dataset.documentImport;
      error.textContent = '';
      render();
      dialog.showModal();
    });
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  choose.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file || busy) return;
    error.textContent = '';
    setBusy(true);
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('حجم الملف أكبر من ٥ ميغابايت.');
      documents = parseDocumentImport(await file.text());
      fileName = file.name;
    } catch (issue) {
      error.textContent = issue.message || 'تعذر قراءة ملف الاستيراد.';
    } finally {
      setBusy(false);
      render();
    }
  });

  return { markSaved: (entry) => saved.add(entry) };
}

module.exports = { bindDocumentImportPicker, renderDocumentImportReview };
