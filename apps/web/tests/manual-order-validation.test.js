import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeManualPhone,
  validateManualOrderForm,
  validateManualProof,
} from '../src/manualOrderValidation.ts';

const valid = {
  name: 'أحمد محمد',
  email: '',
  phone: '01008692672',
  address: 'شارع 507، عمارة 1',
  city: 'كوم امبو',
  postcode: '',
  governorate: 'EGASN',
  shippingSelected: true,
  selectedProduct: true,
  quantity: '2',
  lines: [{ quantity: 2, unitPriceMinor: '24000' }],
  discount: '0',
  fees: '0',
  notes: '',
  tags: 'manual',
  proof: { type: 'image/png', size: 100 },
  taxReady: true,
  taxSettingsReady: true,
  taxError: false,
};
test('complete data accepts optional blank fields and exact integer money', () => {
  assert.deepEqual(validateManualOrderForm(valid), []);
  assert.deepEqual(validateManualOrderForm({ ...valid, proof: null }), []);
  assert.deepEqual(
    validateManualOrderForm({ ...valid, discount: '', fees: '', phone: '+20 (100) 869-2672' }),
    [],
  );
  assert.equal(normalizeManualPhone('٠١٠ ٠٨٦٩٢٦٧٢'), '01008692672');
  assert.equal(normalizeManualPhone('۰۱۰۰۸۶۹۲۶۷۲'), '01008692672');
});
test('all missing fields are identified together and invalid optional values are explained', () => {
  const issues = validateManualOrderForm({
    ...valid,
    name: ' ',
    phone: '',
    address: '',
    governorate: '',
    shippingSelected: false,
    selectedProduct: false,
    lines: [],
    proof: null,
    taxReady: false,
  });
  for (const field of ['name', 'phone', 'address', 'governorate', 'product', 'tax'])
    assert.ok(
      issues.some((issue) => issue.field === field),
      field,
    );
  const invalid = validateManualOrderForm({
    ...valid,
    email: 'abc@',
    phone: 'not-a-phone',
    quantity: '1.5',
    discount: '48001',
    fees: '-1',
    notes: 'x'.repeat(5001),
    tags: 'x'.repeat(81),
  });
  for (const field of ['email', 'phone', 'quantity', 'discount', 'fees', 'notes', 'tags'])
    assert.ok(
      invalid.some((issue) => issue.field === field),
      field,
    );
  assert.ok(invalid.some((issue) => issue.message === 'discountExcess'));
});
test('bounds quantities, amounts and line counts without losing minor-unit precision', () => {
  for (const quantity of ['0', '-1', '100001', '1e3', '1.5', ''])
    assert.ok(
      validateManualOrderForm({ ...valid, quantity }).some((issue) => issue.field === 'quantity'),
    );
  for (const discount of ['1.5', '-1', '1e3', '1234567890123456789'])
    assert.ok(
      validateManualOrderForm({ ...valid, discount }).some(
        (issue) => issue.message === 'discountInvalid',
      ),
    );
  assert.ok(
    validateManualOrderForm({ ...valid, lines: Array(501).fill(valid.lines[0]) }).some(
      (issue) => issue.message === 'linesLimit',
    ),
  );
  assert.ok(
    validateManualOrderForm({ ...valid, taxError: true }).some(
      (issue) => issue.message === 'taxFailed',
    ),
  );
});
test('proof validation rejects wrong types, empty files and oversized files before order creation', () => {
  assert.equal(validateManualProof(null), null);
  assert.equal(validateManualProof({ type: 'text/plain', size: 100 }).message, 'proofType');
  for (const size of [0, 5 * 1024 * 1024 + 1])
    assert.equal(validateManualProof({ type: 'image/png', size }).message, 'proofSize');
  assert.equal(validateManualProof({ type: 'application/pdf', size: 5 * 1024 * 1024 }), null);
});
