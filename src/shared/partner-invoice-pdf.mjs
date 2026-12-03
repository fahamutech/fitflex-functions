// Partner monetisation · P4: PDF of a partner invoice (pdfkit, built-in Helvetica, A4).
// Every invoice in this phase is a TEST document: the notice is printed at the top of the page, a diagonal
// TEST watermark covers it, and the footer says it is not a tax invoice and not a fiscal receipt.
// Labels are English only for now: Swahili awaits native review (no translation is invented here).
import { pdfkitClass } from './vendor-document-pdf.mjs';
import { TEST_DOCUMENT_NOTICE } from './partner-billing.mjs';
import { formatTsh } from './money-display.mjs';

const money = v => formatTsh(v);
const day = v => (v ? new Date(new Date(v).getTime() + 3 * 3_600_000).toISOString().slice(0, 10) : '—');
const STATUS = { draft: 'DRAFT (PREVIEW)', issued: 'ISSUED', partially_paid: 'PARTIALLY PAID', paid: 'PAID', void: 'VOID' };

/** @param detail what billing.invoiceDetail() returns → Buffer */
export async function renderPartnerInvoicePdf(detail) {
  const PDFDocument = await pdfkitClass();
  const { invoice, lines, creditNotes = [] } = detail;
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `TEST invoice ${invoice.number || '(draft)'}`, Subject: 'Test document — not a fiscal receipt' }, lang: 'en' });
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const W = doc.page.width - 96;

  // Watermark first, so the text sits on top of it.
  doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] }).fontSize(110).fillColor('#000000').opacity(0.07)
    .font('Helvetica-Bold').text(invoice.status === 'void' ? 'VOID' : 'TEST', 0, doc.page.height / 2 - 60, { width: doc.page.width, align: 'center' }).restore().opacity(1);

  doc.rect(48, 40, W, 34).fill('#111111');
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9).text(TEST_DOCUMENT_NOTICE, 56, 52, { width: W - 16, align: 'center' });
  doc.fillColor('#111111');

  doc.font('Helvetica-Bold').fontSize(20).text('FitFlex Africa', 48, 96);
  doc.font('Helvetica').fontSize(10).fillColor('#444444').text('Partner invoice (test)', 48, 120);
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(12).text(invoice.number || 'DRAFT — no number yet', 300, 96, { width: W - 252, align: 'right' });
  doc.font('Helvetica').fontSize(10).text(`Status: ${STATUS[invoice.status] || invoice.status}`, 300, 114, { width: W - 252, align: 'right' });
  doc.text(`Issued: ${day(invoice.issuedAt)}    Due: ${day(invoice.dueAt)}`, 300, 128, { width: W - 252, align: 'right' });

  doc.font('Helvetica-Bold').fontSize(10).text('Billed to', 48, 160);
  doc.font('Helvetica').text(String(invoice.billTo?.name || ''), 48, 174);
  doc.fillColor('#444444').text(`${invoice.billTo?.partnerType || ''} partner · account ${invoice.billingAccountId}`, 48, 188).fillColor('#111111');
  const tax = invoice.taxSnapshot || {};
  doc.font('Helvetica-Bold').text('Tax configuration (test)', 300, 160, { width: W - 252, align: 'right' });
  doc.font('Helvetica').text(`${tax.jurisdiction || '—'} · ${tax.treatment || '—'}${tax.rateBps ? ` · ${(tax.rateBps / 100).toFixed(2)}%` : ''} · prices ${tax.pricesIncludeTax ? 'include' : 'exclude'} tax`, 300, 174, { width: W - 252, align: 'right' });

  let y = 226;
  const cols = [{ x: 48, w: 232, label: 'Description', align: 'left' }, { x: 280, w: 36, label: 'Qty', align: 'right' }, { x: 316, w: 78, label: 'Unit price', align: 'right' }, { x: 394, w: 70, label: 'Discount', align: 'right' }, { x: 464, w: 83, label: 'Amount', align: 'right' }];
  doc.rect(48, y - 6, W, 22).fill('#F0F0F0').fillColor('#111111').font('Helvetica-Bold').fontSize(9);
  for (const c of cols) doc.text(c.label, c.x + 4, y, { width: c.w - 8, align: c.align });
  y += 24;
  doc.font('Helvetica').fontSize(9);
  for (const l of lines) {
    const period = l.periodStart && l.periodEnd ? `\n${day(l.periodStart)} to ${day(l.periodEnd)}` : '';
    const text = `${l.description}${period}`;
    const h = Math.max(16, doc.heightOfString(text, { width: cols[0].w - 8 }) + 6);
    if (y + h > doc.page.height - 190) { doc.addPage(); y = 60; }
    doc.text(text, cols[0].x + 4, y, { width: cols[0].w - 8 });
    doc.text(String(l.quantity), cols[1].x + 4, y, { width: cols[1].w - 8, align: 'right' });
    doc.text(money(l.unitPriceTzs), cols[2].x + 4, y, { width: cols[2].w - 8, align: 'right' });
    doc.text(l.discountTzs ? money(l.discountTzs) : '—', cols[3].x + 4, y, { width: cols[3].w - 8, align: 'right' });
    doc.text(money(tax.pricesIncludeTax ? l.grossTzs : l.netTzs), cols[4].x + 4, y, { width: cols[4].w - 8, align: 'right' });
    y += h;
    doc.moveTo(48, y - 3).lineTo(48 + W, y - 3).strokeColor('#DDDDDD').lineWidth(0.5).stroke();
  }
  y += 10;
  const row = (label, value, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10).text(label, 316, y, { width: 148, align: 'right' }).text(value, 464, y, { width: 79, align: 'right' });
    y += bold ? 20 : 16;
  };
  row('Subtotal', money(invoice.subtotalTzs));
  if (invoice.discountTzs) row('Discount', `- ${money(invoice.discountTzs)}`);
  row('Net', money(invoice.netTzs));
  row(`Tax (${tax.treatment || 'not configured'})`, money(invoice.taxTzs));
  row('Total', money(invoice.totalTzs), true);
  if (invoice.status !== 'draft') {
    row('Paid', money(invoice.paidTzs));
    if (invoice.creditedTzs) row('Credited', money(invoice.creditedTzs));
    row('Balance', money(invoice.balanceTzs), true);
  }
  for (const c of creditNotes) { doc.font('Helvetica').fontSize(9).fillColor('#444444').text(`Credit note ${c.number}: ${money(c.totalTzs)} (${c.disposition === 'reduce_balance' ? 'reduces the balance' : 'added to account credit'})`, 48, y, { width: W }); y += 14; }

  doc.fillColor('#444444').font('Helvetica').fontSize(8).text(
    'This is a TEST document produced in an isolated test environment. It is not a tax invoice, not a demand for payment and not a valid fiscal receipt. '
    + 'Tax treatment shown is a test configuration that has not been approved by an accountant or legal adviser.',
    48, doc.page.height - 96, { width: W, align: 'center' });
  doc.end();
  return done;
}
