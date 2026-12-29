import { z } from 'zod';

const id = z.number().int().positive();
const optionalId = z.number().int().nonnegative();
const label = z.string().trim().min(1).max(200);
const sku = z.string().trim().min(1).max(100);
const decimal = z.string().regex(/^(?:\d{1,10}(?:\.\d{1,4})?)?$/);
const price = z.string().regex(/^(?:\d{1,10}(?:\.\d{1,2})?)?$/);
const date = z.union([z.iso.date(), z.literal('')]);
const options = z.record(label, label);
const version = z.string().min(1).max(128);
const baseTerm = {
  name: label,
  slug: z.string().max(600),
  description: z.string().max(32000),
  parent: optionalId,
};
const baseVariation = {
  sku,
  regularPrice: price,
  salePrice: price,
  attributes: options,
  manageStock: z.boolean(),
};
const attr = z.object({
  name: label,
  options: z.array(label).min(1).max(100),
  variation: z.boolean(),
});
const baseProduct = {
  name: label,
  sku,
  slug: z.string().max(600),
  type: z.enum(['simple', 'variable']),
  status: z.enum(['publish', 'draft', 'pending', 'private']),
  description: z.string().max(100000),
  shortDescription: z.string().max(24000),
  regularPrice: price,
  salePrice: price,
  saleFrom: date,
  saleTo: date,
  weight: decimal,
  length: decimal,
  width: decimal,
  height: decimal,
  shippingClass: z.string().max(600),
  visibility: z.enum(['visible', 'catalog', 'search', 'hidden']),
  featured: z.boolean(),
  manageStock: z.boolean(),
  backorders: z.enum(['no', 'notify', 'yes']),
  attributes: z.array(attr).max(40),
};
const edit = { id: id.optional(), version: version.optional() };
const paired = (v: { id?: number | undefined; version?: string | undefined }) =>
  (v.id === undefined) === (v.version === undefined);
const ids = z
  .array(id)
  .max(100)
  .refine((v) => new Set(v).size === v.length);
const termInput = z.strictObject({ ...baseTerm, ...edit, imageId: optionalId }).refine(paired);
const variationInput = z.strictObject({ ...baseVariation, id: optionalId, imageId: optionalId });
const asUnits = (v: string) => {
  if (!decimal.safeParse(v).success) return 0n;
  const [units, fraction = ''] = v.split('.');
  return BigInt(units || '0') * 10000n + BigInt(fraction.padEnd(4, '0'));
};
const validPrice = (v: { regularPrice: string; salePrice: string }) =>
  !v.salePrice || (!!v.regularPrice && asUnits(v.salePrice) < asUnits(v.regularPrice));
const productInput = z
  .strictObject({
    ...baseProduct,
    ...edit,
    imageIds: ids,
    categoryIds: ids,
    authorIds: ids,
    brandIds: ids,
    variations: z.array(variationInput).max(100),
  })
  .refine(paired)
  .refine((v) => {
    if (v.saleFrom && v.saleTo && v.saleFrom > v.saleTo) return false;
    if (v.type === 'simple')
      return !v.variations.length && (v.status !== 'publish' || !!v.regularPrice) && validPrice(v);
    if (!v.variations.length && v.status === 'publish') return false;
    const skus = new Set([v.sku.toLowerCase()]);
    const combinations = new Set<string>();
    const attributes = v.attributes.filter((a) => a.variation);
    return v.variations.every((row) => {
      const key = row.sku.toLowerCase();
      if (skus.has(key) || !validPrice(row) || (v.status === 'publish' && !row.regularPrice))
        return false;
      skus.add(key);
      if (
        !attributes.length ||
        Object.keys(row.attributes).length !== attributes.length ||
        !attributes.every((a) => a.options.includes(row.attributes[a.name] ?? ''))
      )
        return false;
      const combo = JSON.stringify(attributes.map((a) => row.attributes[a.name]));
      if (combinations.has(combo)) return false;
      combinations.add(combo);
      return true;
    });
  });
const alt = z.string().max(500);
const mediaInput = z.union([
  z.strictObject({ id, alt, version }),
  z.strictObject({
    filename: z
      .string()
      .max(180)
      .regex(/^[^\\/\u0000-\u001f]+\.(jpe?g|png|webp)$/i),
    alt,
    base64: z.string().min(12).max(5592408).base64(),
  }),
]);
const deleteInput = z.strictObject({
  id,
  version: version.regex(/\S/),
  action: z.literal('delete'),
});
const termCommand = z.union([deleteInput, termInput]);
export const plusInputs = {
  products: z.union([deleteInput, productInput]),
  categories: termCommand,
  authors: termCommand,
  brands: termCommand,
  media: z.union([deleteInput, mediaInput]),
};
export const plusResource = z.enum(['products', 'categories', 'authors', 'brands', 'media']);
export type PlusResource = z.infer<typeof plusResource>;
export const plusCommand = z.strictObject({
  operationId: z.uuid(),
  data: z.record(z.string(), z.unknown()),
});
export const plusPaging = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  perPage: z.coerce.number().int().min(1).max(50).default(20),
});
export const plusListQuery = plusPaging.extend({
  sort: z.enum(['newest', 'name', 'oldest']).optional(),
  search: z.string().max(120).optional(),
  status: z.enum(['draft', 'publish', 'pending', 'private']).optional(),
  stockStatus: z.enum(['instock', 'outofstock', 'onbackorder']).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  authorId: z.coerce.number().int().positive().optional(),
  brandId: z.coerce.number().int().positive().optional(),
});
const text = z.string();
const media = z.object({
  id,
  version,
  url: text,
  thumbnail: text,
  alt: text,
  title: text,
});
const term = z.object({
  ...baseTerm,
  id,
  name: text,
  slug: text,
  description: text,
  image: media.nullable(),
  count: optionalId,
  version,
});
const product = z.object({
  ...baseProduct,
  id,
  version,
  // Existing products can predate editor bounds. Keep them readable for review.
  name: text,
  slug: text,
  description: text,
  shortDescription: text,
  weight: text,
  length: text,
  width: text,
  height: text,
  shippingClass: text,
  attributes: z.array(z.object({ name: text, options: z.array(text), variation: z.boolean() })),
  type: text,
  status: text,
  sku: text,
  regularPrice: text,
  salePrice: text,
  stockStatus: text,
  stockQuantity: z.number().nullable(),
  images: z.array(media),
  categories: z.array(term),
  brands: z.array(term),
  authors: z.array(term),
  variations: z.array(
    z.object({
      ...baseVariation,
      id,
      sku: text,
      regularPrice: text,
      salePrice: text,
      image: media.nullable(),
      attributes: z.union([z.record(text, text), z.tuple([]).transform(() => ({}))]),
    }),
  ),
});
// A list must not depend on editable descriptions, dates, attributes or variations.
// Also project legacy (pre-1.0.2) responses down to these fields before sending to the browser.
const productTerms = z.array(term.pick({ id: true, name: true }));
const productRow = product
  .pick({
    id: true,
    name: true,
    sku: true,
    type: true,
    status: true,
    regularPrice: true,
    salePrice: true,
    manageStock: true,
    stockStatus: true,
  })
  .extend({
    stockQuantity: z
      .union([
        z.number(),
        z
          .string()
          .regex(/^-?\d+(?:\.\d+)?$/)
          .transform(Number)
          .pipe(z.number()),
      ])
      .nullable(),
    images: z.array(z.unknown()).transform((images) => {
      const cover = media.safeParse(images[0]);
      return cover.success ? [cover.data] : [];
    }),
    categories: productTerms,
    authors: productTerms,
    brands: productTerms,
  });
export const plusOutputs = {
  products: product,
  categories: term,
  authors: term,
  brands: term,
  media,
};
export const plusPage = (key: PlusResource) =>
  z.object({
    items: z.array(key === 'products' ? productRow : plusOutputs[key]).max(50),
    total: optionalId,
    page: id,
    pages: optionalId,
  });
export const plusPairingInput = z.strictObject({
  connectionId: z.string().min(1).max(256),
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_~+.\/-]{32,256}={0,2}$/),
});
// Delete commands were introduced in the 1.0.3 WordPress plugin.
export function plusDeleteSupport(version: string) {
  if (/^1\.0(?:\.[012])?$/u.test(version)) return 'unsupported';
  if (/^[1-9]\d{0,5}\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/u.test(version)) return 'supported';
  return 'unknown';
}

export const plusHealth = z.object({
  version: text,
  wooVersion: text,
  wordpressVersion: text,
  storeUrl: text,
  authorSource: text,
  brandSource: text,
  stockReady: z.boolean(),
  paymobAvailable: z.boolean(),
  warnings: z.array(text),
});
export const plusOverview = z.object({
  total: optionalId,
  published: optionalId,
  drafts: optionalId,
  inStock: optionalId,
  outOfStock: optionalId,
  backorders: optionalId,
  noImage: optionalId,
  noPrice: optionalId,
  noSku: optionalId,
  categories: optionalId,
  authors: optionalId,
  brands: optionalId,
  recent: z.array(productRow),
});
export const plusShipping = z.object({ items: z.array(z.object({ slug: text, name: text })) });
export const plusReceipt = z.object({ id, version: version.optional() });
export const plusDeleteReceipt = z.strictObject({ id, deleted: z.literal(true) });
