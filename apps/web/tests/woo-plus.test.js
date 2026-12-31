import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blankProduct,
  storefrontProductUrl,
  blankVariation,
  productPayload,
  validateProduct,
} from '../src/plusProduct.ts';
import { validateImage } from '../src/plusFiles.ts';
import catalog from '../src/locales/en.json' with { type: 'json' };

const t = catalog.wooPlus;
test('Storefront links use the connected store path and a published product ID', () => {
  const item = { id: 45, status: 'publish' };
  assert.equal(
    storefrontProductUrl('https://sandbox.test/shop?old=1#top', item),
    'https://sandbox.test/shop/?post_type=product&p=45',
  );
  assert.equal(
    storefrontProductUrl('https://sandbox.test/', item),
    'https://sandbox.test/?post_type=product&p=45',
  );
  for (const url of [undefined, '', 'bad url', 'javascript:void(0)', 'https://user@store.test/'])
    assert.equal(storefrontProductUrl(url, item), undefined);
  for (const status of ['draft', 'pending', 'private', 'unknown'])
    assert.equal(storefrontProductUrl('https://store.test/', { ...item, status }), undefined);
  for (const id of [0, -1, 4.5, NaN])
    assert.equal(storefrontProductUrl('https://store.test/', { ...item, id }), undefined);
});

const simple = () => ({ ...blankProduct(), name: 'Physics', sku: 'PHY-1' });
test('Plus requires identity, verifies decimal precision, scheduled discounts and pricing on publish', () => {
  const item = simple();
  assert.equal(validateProduct(blankProduct(), t), t.required);
  assert.equal(item.status, 'publish');
  assert.equal(productPayload(item).status, 'publish');
  item.status = 'draft';
  assert.equal(validateProduct(item, t), null);
  item.status = 'publish';
  assert.equal(validateProduct(item, t), t.priceError);
  item.regularPrice = '9999999999.9999';
  assert.equal(validateProduct(item, t), t.priceError);
  item.regularPrice = '9999999999.99';
  item.salePrice = '9999999999.989';
  assert.equal(validateProduct(item, t), t.priceError);
  item.salePrice = '9999999999.98';
  assert.equal(validateProduct(item, t), null);
  item.salePrice = item.regularPrice;
  assert.equal(validateProduct(item, t), t.priceError);
  item.salePrice = '-1';
  assert.equal(validateProduct(item, t), t.priceError);
  item.salePrice = '0';
  item.saleFrom = '2026-12-10';
  item.saleTo = '2026-12-09';
  assert.equal(validateProduct(item, t), t.dateError);
});
test('Plus preserves versions, product attributes and ordered media without writing stock quantities', () => {
  const item = simple();
  const created = productPayload(item);
  for (const key of ['id', 'version', 'stockStatus', 'stockQuantity'])
    assert.equal(key in created, false);
  item.id = 7;
  item.version = 'snapshot';
  item.images = [{ id: 89 }, { id: 28 }];
  item.categories = [{ id: 2 }];
  item.authors = [{ id: 99 }];
  item.brands = [{ id: 31 }];
  item.stockQuantity = 700;
  const changed = productPayload(item);
  assert.equal(changed.id, 7);
  assert.equal(changed.version, 'snapshot');
  assert.deepEqual(changed.imageIds, [89, 28]);
  assert.deepEqual(changed.categoryIds, [2]);
  assert.deepEqual(changed.brandIds, [31]);
  assert.deepEqual(changed.authorIds, [99]);
  assert.equal('stockQuantity' in changed, false);
});
test('Plus validates option membership, child and parent SKU uniqueness, combinations and image IDs', () => {
  const item = {
    ...simple(),
    type: 'variable',
    status: 'publish',
    attributes: [{ name: 'Cover', variation: true, options: ['A', 'B'] }],
  };
  const row = {
    ...blankVariation(),
    id: 24,
    sku: 'PHY-1-A',
    attributes: { Cover: 'A' },
    regularPrice: '30',
    image: { id: 12 },
  };
  assert.equal(validateProduct(item, t), t.variationError);
  item.variations = [row];
  assert.equal(validateProduct(item, t), null);
  const out = productPayload(item).variations[0];
  assert.equal(out.imageId, 12);
  assert.equal(out.id, 24);
  assert.deepEqual(out.attributes, { Cover: 'A' });
  item.variations.push({ ...row, id: 0, sku: 'PHY-1-B' });
  assert.equal(validateProduct(item, t), t.variationError);
  item.variations[1].attributes = { Cover: 'Unknown' };
  assert.equal(validateProduct(item, t), t.variationError);
  item.variations[1].attributes = { Cover: 'B' };
  assert.equal(validateProduct(item, t), null);
  item.variations[1].sku = 'phy-1';
  assert.equal(validateProduct(item, t), t.variationError);
  item.variations[1].sku = 'PHY-1-A';
  assert.equal(validateProduct(item, t), t.variationError);
});
test('Plus rejects images with disallowed types, names, contents or sizes before decoding', async () => {
  for (const file of [
    new File(['a'], 'sample.svg'),
    new File(['<svg>'], 'x.png', { type: 'image/png' }),
    new File([new Uint8Array(4194305)], 'x.jpg'),
    new File(['x'], 'folder/file.webp'),
  ])
    assert.equal(await validateImage(file), false);
});
