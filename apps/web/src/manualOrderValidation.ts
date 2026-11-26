export type ManualField =
  | 'name'
  | 'email'
  | 'phone'
  | 'address'
  | 'city'
  | 'postcode'
  | 'governorate'
  | 'product'
  | 'quantity'
  | 'discount'
  | 'fees'
  | 'notes'
  | 'tags'
  | 'proof'
  | 'tax';
export type ManualValidationMessage =
  | 'nameRequired'
  | 'nameLong'
  | 'emailInvalid'
  | 'phoneInvalid'
  | 'addressRequired'
  | 'addressLong'
  | 'cityLong'
  | 'postcodeLong'
  | 'governorateRequired'
  | 'productRequired'
  | 'quantityInvalid'
  | 'linesLimit'
  | 'discountInvalid'
  | 'discountExcess'
  | 'feesInvalid'
  | 'notesLong'
  | 'tagsInvalid'
  | 'proofRequired'
  | 'proofType'
  | 'proofSize'
  | 'taxUnavailable'
  | 'taxPending'
  | 'taxFailed';
export type ManualIssue = { field: ManualField; message: ManualValidationMessage };
export type ManualValidationInput = {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  postcode: string;
  governorate: string;
  shippingSelected: boolean;
  selectedProduct: boolean;
  quantity: string;
  lines: readonly { quantity: number; unitPriceMinor: string }[];
  discount: string;
  fees: string;
  notes: string;
  tags: string;
  proof: { type: string; size: number } | null;
  proofTypes?: readonly string[];
  proofMaxBytes?: number;
  taxReady: boolean;
  taxSettingsReady: boolean;
  taxError: boolean;
};

export const normalizeManualPhone = (value: string): string =>
  value
    .replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0)))
    .replace(/[\s()\-]/gu, '');
const minorAmount = (value: string): boolean => /^\d{1,18}$/u.test(value || '0');
export const validManualQuantity = (value: string): boolean =>
  /^[1-9]\d{0,5}$/u.test(value) && Number(value) <= 100000;
export const validateManualProof = (
  proof: ManualValidationInput['proof'],
  types: readonly string[] = ['image/jpeg', 'image/png', 'application/pdf'],
  maxBytes = 5 * 1024 * 1024,
): ManualIssue | null => {
  if (!proof) return { field: 'proof', message: 'proofRequired' };
  if (!types.includes(proof.type)) return { field: 'proof', message: 'proofType' };
  if (!Number.isSafeInteger(proof.size) || proof.size < 1 || proof.size > maxBytes)
    return { field: 'proof', message: 'proofSize' };
  return null;
};
export const validateManualOrderForm = (input: ManualValidationInput): ManualIssue[] => {
  const issues: ManualIssue[] = [];
  const add = (field: ManualField, message: ManualValidationMessage) =>
    issues.push({ field, message });
  if (!input.name.trim()) add('name', 'nameRequired');
  else if (input.name.trim().length > 240) add('name', 'nameLong');
  if (
    input.email.trim() &&
    (input.email.trim().length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(input.email.trim()))
  )
    add('email', 'emailInvalid');
  if (!/^\+?\d{8,15}$/u.test(normalizeManualPhone(input.phone))) add('phone', 'phoneInvalid');
  if (!input.address.trim()) add('address', 'addressRequired');
  else if (input.address.trim().length > 500) add('address', 'addressLong');
  if (input.city.length > 120) add('city', 'cityLong');
  if (input.postcode.length > 40) add('postcode', 'postcodeLong');
  if (!input.governorate || !input.shippingSelected) add('governorate', 'governorateRequired');
  if (!input.lines.length && !input.selectedProduct) add('product', 'productRequired');
  if (input.selectedProduct && !validManualQuantity(input.quantity))
    add('quantity', 'quantityInvalid');
  if (input.lines.length > 500) add('product', 'linesLimit');
  if (!minorAmount(input.discount)) add('discount', 'discountInvalid');
  else {
    const subtotal = input.lines.reduce(
      (sum, line) => sum + BigInt(line.quantity) * BigInt(line.unitPriceMinor),
      0n,
    );
    if (BigInt(input.discount || '0') > subtotal) add('discount', 'discountExcess');
  }
  if (!minorAmount(input.fees)) add('fees', 'feesInvalid');
  if (input.notes.length > 5000) add('notes', 'notesLong');
  const tags = input.tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  if (tags.length > 50 || tags.some((tag) => tag.length > 80)) add('tags', 'tagsInvalid');
  const proof = validateManualProof(input.proof, input.proofTypes, input.proofMaxBytes);
  if (proof) issues.push(proof);
  if (!input.taxSettingsReady) add('tax', 'taxUnavailable');
  else if (input.taxError) add('tax', 'taxFailed');
  else if (!input.taxReady) add('tax', 'taxPending');
  return issues;
};
