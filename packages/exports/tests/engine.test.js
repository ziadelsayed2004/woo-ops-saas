import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  generateExport,
  generateExportChunk,
  materializeRows,
  previewExport,
  sanitizeSpreadsheetValue,
} from '../dist/index.js';

const order = {
  id: 'order-1',
  orderNumber: '1001',
  currency: 'EGP',
  grandTotalMinor: '125050',
  billing: { phone: '01001234567', email: 'buyer@example.test' },
  lines: [
    { name: 'Safe product', sku: '00123', quantity: 2, totalMinor: '100000' },
    { name: '=2+2', sku: '+danger', quantity: 1, totalMinor: '25050' },
  ],
};

const profile = (format) => ({
  name: 'Shipping export',
  version: 1,
  format,
  rowMode: 'line',
  filenameTemplate: 'shipping-{date}',
  columns: [
    { key: 'orderNumber', label: 'Order', type: 'text' },
    { key: 'billing.phone', label: 'Phone', type: 'text' },
    { key: 'line.sku', label: 'SKU', type: 'text' },
    { key: 'line.name', label: 'Product', type: 'text' },
    { key: 'line.quantity', label: 'Qty', type: 'number' },
    { key: 'grandTotalMinor', label: 'Total minor', type: 'money' },
  ],
});

test('formula-like values are prefixed without changing safe text', () => {
  assert.equal(sanitizeSpreadsheetValue('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetValue('+20100000000'), "'+20100000000");
  assert.equal(sanitizeSpreadsheetValue('00123'), '00123');
  assert.equal(sanitizeSpreadsheetValue('طلب ١٢٣۴'), 'طلب 1234');
});

test('full-name columns join only their address name parts and preserve safe text in real XLSX files', async () => {
  const cases = [
    {
      billing: { first_name: '  أحمد   محمد ', last_name: ' علي  ' },
      shipping: { first_name: ' سلمى ', last_name: 'حسن' },
      expected: ['أحمد محمد علي', 'سلمى حسن'],
    },
    {
      billing: { first_name: 'محمد أحمد عبد الله' },
      shipping: { last_name: 'Last only' },
      expected: ['محمد أحمد عبد الله', 'Last only'],
    },
    {
      billing: { last_name: 'Last name' },
      shipping: { first_name: 'First only' },
      expected: ['Last name', 'First only'],
    },
    { billing: { first_name: '  ', last_name: null }, shipping: {}, expected: ['', ''] },
    {
      billing: { first_name: ' =HYPERLINK("bad")', last_name: ' Name' },
      shipping: { first_name: '@unsafe' },
      expected: ['\'=HYPERLINK("bad") Name', "'@unsafe"],
    },
    {
      billing: { first_name: 'Long customer name repeated '.repeat(5), last_name: 'Family' },
      shipping: { first_name: 5, last_name: {} },
      expected: [`${'Long customer name repeated '.repeat(5)}Family`, ''],
    },
  ];
  for (const origin of ['woo', 'manual']) {
    for (const [key, index] of [
      ['billingFullName', 0],
      ['shippingFullName', 1],
    ]) {
      const exportProfile = {
        ...profile('xlsx'),
        rowMode: 'order',
        columns: [
          { key: `woo.${key}`, label: 'الاسم بالكامل', type: 'text' },
          { key: 'billing.phone', label: 'الهاتف', type: 'text' },
        ],
      };
      const result = await generateExport({
        profile: exportProfile,
        orders: cases.map((item) => ({
          ...order,
          origin,
          billing: { phone: '01001234567', ...item.billing },
          shipping: item.shipping,
        })),
      });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(result.bytes);
      const sheet = workbook.worksheets[0];
      assert.equal(sheet.getCell('A1').value, 'الاسم بالكامل');
      cases.forEach((item, row) =>
        assert.equal(sheet.getCell(row + 2, 1).value ?? '', item.expected[index]),
      );
      assert.equal(sheet.getCell('B2').value, '01001234567');
      assert.equal(sheet.getCell('A6').type, ExcelJS.ValueType.String);
      assert.equal(sheet.getColumn(1).alignment.wrapText, true);
      assert.ok(sheet.getColumn(1).width <= 38);
      assert.equal(sheet.getCell('A1').fill.fgColor.argb, 'FFF1F3F5');
      assert.equal(sheet.views[0].rightToLeft, true);
      assert.deepEqual(
        previewExport({
          profile: exportProfile,
          orders: [{ ...order, billing: cases[0].billing, shipping: cases[0].shipping }],
        }).rows[0][0],
        cases[0].expected[index],
      );
    }
  }
});

test('custom legacy split-name columns remain unchanged for immutable old profiles', async () => {
  const legacy = {
    ...profile('xlsx'),
    rowMode: 'order',
    columns: [
      { key: 'woo.billingFirstName', label: 'First', type: 'text' },
      { key: 'woo.billingLastName', label: 'Last', type: 'text' },
      { key: 'woo.shippingFirstName', label: 'Recipient first', type: 'text' },
      { key: 'woo.shippingLastName', label: 'Recipient last', type: 'text' },
    ],
  };
  const preview = previewExport({
    profile: legacy,
    orders: [
      {
        ...order,
        billing: { first_name: ' Ahmed ', last_name: 'Ali' },
        shipping: { first_name: 'Recipient', last_name: 'Family' },
      },
    ],
  });
  assert.deepEqual(preview.rows[0], [' Ahmed ', 'Ali', 'Recipient', 'Family']);
  assert.equal(preview.columns.length, 4);
});

test('manual store-tax snapshots export net subtotal, saved tax and gross total exactly', async () => {
  const result = await generateExport({
    profile: {
      ...profile('xlsx'),
      rowMode: 'order',
      columns: [
        { key: 'woo.orderSubtotal', label: 'Subtotal', type: 'text' },
        { key: 'woo.orderTax', label: 'Tax', type: 'text' },
        { key: 'woo.orderTotal', label: 'Total', type: 'text' },
      ],
    },
    orders: [
      {
        ...order,
        origin: 'manual',
        taxMode: 'store',
        grandTotalMinor: '11400',
        amounts: { merchandiseSubtotalMinor: '10000', taxMinor: '1400' },
      },
    ],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  assert.deepEqual(workbook.worksheets[0].getRow(2).values.slice(1), ['100.00', '14.00', '114.00']);
});

test('Arabic labels and values remain UTF-8 export data', async () => {
  const result = await generateExport({
    profile: {
      ...profile('csv'),
      rowMode: 'order',
      filenameTemplate: 'arabic-{format}',
      columns: [{ key: 'customerName', label: 'اسم العميل', type: 'text' }],
    },
    orders: [{ ...order, customerName: 'أحمد' }],
  });
  const csv = new TextDecoder().decode(result.bytes);
  assert.match(csv, /اسم العميل/);
  assert.match(csv, /أحمد/);
});

test('CSV export materializes line rows, preserves text, and records checksum', async () => {
  const result = await generateExport({
    profile: profile('csv'),
    orders: [order],
    snapshotId: 'selection-1',
  });
  assert.deepEqual([...result.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder().decode(result.bytes.slice(3));
  assert.equal(result.orderCount, 1);
  assert.equal(result.rowCount, 2);
  assert.equal(result.filename, 'shipping-export.csv');
  assert.match(csv, /^Order,Phone,SKU,Product,Qty,Total minor\r\n/);
  assert.match(csv, /1001,01001234567,00123,Safe product,2,125050/);
  assert.match(csv, /1001,01001234567,'\+danger,'=2\+2,1,125050/);
  assert.match(result.checksum, /^[a-f0-9]{64}$/);
  assert.equal(result.snapshotHash.length, 64);
});

test('XLSX export has a frozen header, text formatting, and no formula cells', async () => {
  const result = await generateExport({ profile: profile('xlsx'), orders: [order] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  const sheet = workbook.worksheets[0];
  assert.ok(sheet);
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell('A2').value, '1001');
  assert.equal(sheet.getCell('B2').value, '01001234567');
  assert.equal(sheet.getCell('C2').value, '00123');
  assert.equal(sheet.getCell('C2').numFmt, '@');
  assert.equal(sheet.getCell('D3').value, "'=2+2");
  assert.equal(sheet.getCell('D3').type, ExcelJS.ValueType.String);
  assert.equal(sheet.views[0]?.state, 'frozen');
  assert.ok(sheet.getColumn(1).width >= 10);
  assert.ok(sheet.getColumn(4).width <= 42);
  assert.equal(sheet.getColumn(4).alignment.wrapText, true);
});

test('Arabic XLSX exports use RTL sheets and branded Arabic headers', async () => {
  const result = await generateExport({
    profile: {
      ...profile('xlsx'),
      name: 'طلبات Woo XLSX v4',
      rowMode: 'order',
      columns: [
        { key: 'orderNumber', label: 'رقم الطلب', type: 'text' },
        { key: 'billing.phone', label: 'رقم الهاتف', type: 'text' },
      ],
    },
    orders: [order],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.name, 'الطلبات');
  assert.equal(sheet.views[0]?.rightToLeft, true);
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['رقم الطلب', 'رقم الهاتف']);
  assert.equal(sheet.getCell('A1').fill.fgColor.argb, 'FFF1F3F5');
  assert.equal(sheet.getRow(1).height, 24);
  assert.equal(sheet.getCell('A1').font.color.argb, 'FF263238');
});

test('Egypt governorate codes are exported as readable Arabic names', async () => {
  const result = await generateExport({
    profile: {
      ...profile('xlsx'),
      rowMode: 'order',
      columns: [{ key: 'shipping.state', label: 'المحافظة', type: 'text' }],
    },
    orders: [{ ...order, shipping: { state: 'EGSHR' } }],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  assert.equal(workbook.worksheets[0].getCell('A2').value, 'الشرقية');
});

test('Woo-style order-line sheet keeps state codes and adds readable governorates', async () => {
  const result = await generateExport({
    profile: {
      ...profile('xlsx'),
      filenameTemplate: 'orders-{date}-{format}',
      columns: [
        { key: 'woo.orderNumber', label: 'Order Number', type: 'text' },
        { key: 'woo.billingState', label: 'State Code (Billing)', type: 'text' },
        { key: 'woo.billingStateName', label: 'Governorate (Billing)', type: 'text' },
        { key: 'woo.shippingState', label: 'State Code (Shipping)', type: 'text' },
        { key: 'woo.shippingStateName', label: 'Governorate (Shipping)', type: 'text' },
        { key: 'woo.itemName', label: 'Item Name', type: 'text' },
        { key: 'woo.quantity', label: 'Quantity (- Refund)', type: 'text' },
        { key: 'woo.orderTotal', label: 'Order Total Amount', type: 'text' },
      ],
      config: { required: ['woo.orderNumber'] },
    },
    orders: [{ ...order, billing: { state: 'EGSHR' }, shipping: { state: 'EGC' } }],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  const sheet = workbook.worksheets[0];
  assert.equal(result.rowCount, 2);
  assert.equal(result.filename, 'orders-export-xlsx.xlsx');
  assert.deepEqual(sheet.getRow(1).values.slice(1), [
    'Order Number',
    'State Code (Billing)',
    'Governorate (Billing)',
    'State Code (Shipping)',
    'Governorate (Shipping)',
    'Item Name',
    'Quantity (- Refund)',
    'Order Total Amount',
  ]);
  assert.equal(sheet.getCell('B2').value, 'EGSHR');
  assert.equal(sheet.getCell('C2').value, 'الشرقية');
  assert.equal(sheet.getCell('D2').value, 'EGC');
  assert.equal(sheet.getCell('E2').value, 'القاهرة');
  assert.equal(sheet.getCell('F3').value, "'=2+2");
  assert.equal(sheet.getCell('H2').value, '1250.50');
});

test('manual orders use the Woo workbook structure with their local status and line identity', async () => {
  const result = await generateExport({
    profile: {
      ...profile('xlsx'),
      filenameTemplate: 'manual-orders-{date}-{format}',
      columns: [
        { key: 'woo.orderNumber', label: 'رقم الطلب', type: 'text' },
        { key: 'woo.orderStatus', label: 'حالة الطلب', type: 'text' },
        { key: 'woo.orderDate', label: 'تاريخ الطلب', type: 'text' },
        { key: 'woo.billingFirstName', label: 'الاسم الأول', type: 'text' },
        { key: 'woo.billingPhone', label: 'رقم الهاتف', type: 'text' },
        { key: 'woo.shippingStateName', label: 'المحافظة', type: 'text' },
        { key: 'woo.shippingAddress', label: 'عنوان الشحن', type: 'text' },
        { key: 'woo.paymentTitle', label: 'طريقة الدفع', type: 'text' },
        { key: 'woo.shippingAmount', label: 'تكلفة الشحن', type: 'text' },
        { key: 'woo.orderTotal', label: 'إجمالي الطلب', type: 'text' },
        { key: 'woo.itemNumber', label: 'رقم البند', type: 'text' },
        { key: 'woo.itemName', label: 'المنتج', type: 'text' },
        { key: 'woo.quantity', label: 'الكمية', type: 'text' },
      ],
      config: { required: ['woo.orderNumber'] },
    },
    orders: [
      {
        origin: 'manual',
        orderNumber: 'MAN-000007',
        localStatus: 'confirmed',
        remoteStatus: null,
        createdAt: '2026-10-17T09:00:00.000Z',
        grandTotalMinor: '26500',
        billing: { first_name: 'عميل يدوي', phone: '01001234567' },
        shipping: { state: 'EGC', address_1: '1 Test street' },
        paymentMethodTitle: 'Bank transfer',
        amounts: { shippingCollectedMinor: '1500' },
        lines: [
          { lineId: 'manual-line-1', name: 'Product A', quantity: 2 },
          { lineId: 'manual-line-2', name: '=unsafe', quantity: 1 },
        ],
      },
    ],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  const sheet = workbook.worksheets[0];
  assert.equal(result.orderCount, 1);
  assert.equal(result.rowCount, 2);
  assert.equal(result.filename, 'manual-orders-export-xlsx.xlsx');
  assert.equal(sheet.views[0].rightToLeft, true);
  assert.deepEqual(sheet.getRow(2).values.slice(1), [
    'MAN-000007',
    'confirmed',
    '2026-10-17T09:00:00.000Z',
    'عميل يدوي',
    '01001234567',
    'القاهرة',
    '1 Test street',
    'Bank transfer',
    '15.00',
    '265.00',
    'manual-line-1',
    'Product A',
    '2',
  ]);
  assert.equal(sheet.getCell('L3').value, "'=unsafe");
});

test('row modes and chunking are bounded and resumable', async () => {
  const orderWithPackages = { ...order, packages: [{ tracking: 'A' }, { tracking: 'B' }] };
  assert.equal(materializeRows([order], { ...profile('csv'), rowMode: 'line' }).length, 2);
  assert.equal(
    materializeRows([orderWithPackages], { ...profile('csv'), rowMode: 'package' }).length,
    2,
  );
  assert.throws(
    () => materializeRows([order], { ...profile('csv'), rowMode: 'line' }, 1),
    /EXPORT_ROW_LIMIT_EXCEEDED/,
  );
  const first = await generateExportChunk(
    { profile: profile('csv'), orders: [order, order] },
    0,
    1,
  );
  assert.equal(first.result.orderCount, 1);
  assert.equal(first.hasMore, true);
  assert.equal(first.cursor, '1');
  const second = await generateExportChunk(
    { profile: profile('csv'), orders: [order, order] },
    1,
    1,
  );
  assert.equal(second.hasMore, false);
  assert.equal(second.cursor, null);
});

test('profile defaults, transforms, required fields, and preview stay bounded', async () => {
  const configured = {
    ...profile('csv'),
    rowMode: 'order',
    config: {
      required: ['billing.phone'],
      defaults: { currency: 'EGP' },
      transforms: { orderNumber: 'trim' },
    },
  };
  const preview = previewExport(
    { profile: configured, orders: [{ ...order, orderNumber: ' 1001 ', billing: {} }] },
    1,
    10,
  );
  assert.equal(preview.orderCount, 1);
  assert.equal(preview.rowCount, 1);
  assert.equal(preview.errors.length, 1);
  assert.equal(preview.errors[0].key, 'billing.phone');
  assert.equal(preview.rows[0][0], '1001');
  assert.equal(preview.rows[0][1], '');
  await assert.rejects(
    () => generateExport({ profile: configured, orders: [{ ...order, billing: {} }] }),
    /EXPORT_REQUIRED_FIELD_MISSING/,
  );
  assert.throws(
    () => previewExport({ profile: configured, orders: [order] }, 1, 0),
    /EXPORT_PREVIEW_LIMIT_INVALID/,
  );
});

test('Woo order projections export only selected headers and resolve canonical and legacy fields', async () => {
  const sample = {
    ...order,
    origin: 'woo',
    orderNumber: '001001',
    customerName: 'أحمد علي',
    customerPhone: '01000000002',
    customerEmail: 'projected@example.test',
    shipping: { address_1: 'Street 01', address_2: 'Floor 2', state: 'EGC' },
  };
  const orderColumns = [
    { key: 'woo.source', label: 'المصدر' },
    { key: 'woo.customerName', label: 'الاسم بالكامل' },
    { key: 'woo.customerPhone', label: 'الهاتف', type: 'text' },
    { key: 'woo.customerEmail', label: 'البريد الإلكتروني' },
    { key: 'woo.shippingAddress', label: 'عنوان الشحن' },
    { key: 'woo.shippingStateName', label: 'المحافظة' },
    { key: 'woo.orderTotal', label: 'الإجمالي', type: 'money' },
  ];
  const result = await generateExport({
    profile: { ...profile('xlsx'), rowMode: 'order', columns: orderColumns },
    orders: [
      sample,
      {
        ...order,
        origin: 'woo',
        billing: { ...order.billing, first_name: ' سلمى ', last_name: ' حسن ' },
      },
    ],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(result.bytes));
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.views[0].rightToLeft, true);
  assert.deepEqual(
    sheet.getRow(1).values.slice(1),
    orderColumns.map(({ label }) => label),
  );
  assert.deepEqual(sheet.getRow(2).values.slice(1), [
    'WooCommerce',
    'أحمد علي',
    '01000000002',
    'projected@example.test',
    'Street 01 Floor 2',
    'القاهرة',
    '1250.50',
  ]);
  assert.equal(sheet.getCell('C2').numFmt, '@');
  assert.deepEqual(sheet.getRow(3).values.slice(1, 5), [
    'WooCommerce',
    'سلمى حسن',
    '01001234567',
    'buyer@example.test',
  ]);
  assert.equal(sheet.rowCount, 3);

  const lineResult = await generateExport({
    profile: {
      ...profile('xlsx'),
      columns: [
        { key: 'woo.orderNumber', label: 'رقم الطلب', type: 'text' },
        { key: 'woo.sku', label: 'كود المنتج (SKU)', type: 'text' },
        { key: 'woo.quantity', label: 'كمية المنتج', type: 'number' },
      ],
    },
    orders: [sample],
  });
  const lineWorkbook = new ExcelJS.Workbook();
  await lineWorkbook.xlsx.load(Buffer.from(lineResult.bytes));
  const lineSheet = lineWorkbook.worksheets[0];
  assert.deepEqual(lineSheet.getRow(2).values.slice(1), ['001001', '00123', 2]);
  assert.equal(lineSheet.getCell('A2').numFmt, '@');
  assert.equal(lineSheet.getCell('B2').numFmt, '@');
  assert.equal(lineSheet.rowCount, 3);
});
