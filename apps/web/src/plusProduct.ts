import type { Product, PlusCopy, Variation, Term, Media } from './wooPlus';

export function storefrontProductUrl(
  storeUrl: string | undefined,
  item: Pick<Product, 'id' | 'status'>,
): string | undefined {
  if (!storeUrl || item.status !== 'publish' || !Number.isSafeInteger(item.id) || item.id <= 0)
    return;
  try {
    const url = new URL(storeUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    // Let WordPress resolve the permalink, including custom product bases and subdirectory stores.
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    url.search = '?post_type=product&p=' + item.id;
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

export function blankProduct(): Product {
  return {
    id: 0,
    name: '',
    sku: '',
    version: '',
    slug: '',
    status: 'publish',
    type: 'simple',
    regularPrice: '',
    salePrice: '',
    saleFrom: '',
    saleTo: '',
    shortDescription: '',
    description: '',
    shippingClass: '',
    weight: '',
    width: '',
    height: '',
    length: '',
    visibility: 'visible',
    featured: false,
    manageStock: true,
    backorders: 'no',
    stockStatus: 'outofstock',
    stockQuantity: 0,
    attributes: [],
    variations: [],
    images: [],
    categories: [],
    authors: [],
    brands: [],
  };
}
export const blankVariation = (): Variation => ({
  id: 0,
  sku: '',
  regularPrice: '',
  salePrice: '',
  image: null,
  attributes: {},
  manageStock: false,
});
export const stockLabels = (t: PlusCopy): Record<string, string> => ({
  instock: t.inStock,
  onbackorder: t.backorders,
  outofstock: t.outOfStock,
});
export const statusLabels = (t: PlusCopy): Record<string, string> => ({
  draft: t.statusDraft,
  publish: t.published,
  pending: t.statusPending,
  private: t.statusPrivate,
});
export const visibilityLabels = (t: PlusCopy): Record<string, string> => ({
  visible: t.visible,
  catalog: t.shop,
  search: t.searchOnly,
  hidden: t.hidden,
});
export const backorderLabels = (t: PlusCopy): Record<string, string> => ({
  no: t.no,
  notify: t.notify,
  yes: t.yes,
});
export const decimalPattern = /^(?:\d{1,10}(?:\.\d{1,4})?)?$/u;
function units(value: string) {
  const [whole, decimal = ''] = value.split('.');
  return BigInt(whole || '0') * 10000n + BigInt(decimal.padEnd(4, '0'));
}
function validPrice(
  { regularPrice, salePrice }: Pick<Product, 'regularPrice' | 'salePrice'>,
  required: boolean,
) {
  const pricePattern = /^(?:\d{1,10}(?:\.\d{1,2})?)?$/u;
  if (!pricePattern.test(regularPrice) || !pricePattern.test(salePrice)) return false;
  if (!regularPrice) return !required && !salePrice;
  return !salePrice || units(salePrice) < units(regularPrice);
}
export const uniqueOptions = (options: string[]) => [
  ...new Set(options.map((v) => v.trim()).filter(Boolean)),
];
export function validateProduct(item: Product, t: PlusCopy): string | null {
  if (!item.name.trim() || !item.sku.trim()) return t.required;
  if (
    item.name.trim().length > 200 ||
    item.sku.trim().length > 100 ||
    item.slug.length > 600 ||
    [item.categories, item.authors, item.brands, item.images].some((list) => list.length > 100)
  )
    return t.invalid;
  if ([item.weight, item.width, item.height, item.length].some((v) => !decimalPattern.test(v)))
    return t.dimensionsError;
  const required = item.status === 'publish';
  if (item.type === 'simple' && !validPrice(item, required)) return t.priceError;
  if (item.saleFrom && item.saleTo && item.saleFrom > item.saleTo) return t.dateError;
  const names = new Set<string>();
  for (const attr of item.attributes) {
    const name = attr.name.trim().toLowerCase();
    const options = uniqueOptions(attr.options);
    if (
      !name ||
      name.length > 200 ||
      names.has(name) ||
      !options.length ||
      options.length > 100 ||
      options.some((value) => value.length > 200 || value.includes('|'))
    )
      return t.attributeError;
    names.add(name);
  }
  if (item.type === 'variable') {
    const attrs = item.attributes.filter((a) => a.variation);
    if (required && item.variations.length === 0) return t.variationError;
    const skus = new Set([item.sku.trim().toLowerCase()]);
    const choices = new Set<string>();
    for (const variation of item.variations) {
      const sku = variation.sku.trim().toLowerCase();
      const options = attrs.map((a) => variation.attributes[a.name] || '');
      const combination = JSON.stringify(options);
      if (
        !sku ||
        sku.length > 100 ||
        skus.has(sku) ||
        !validPrice(variation, required) ||
        !attrs.length ||
        choices.has(combination) ||
        attrs.some((a, i) => !uniqueOptions(a.options).includes(options[i]!))
      )
        return t.variationError;
      skus.add(sku);
      choices.add(combination);
    }
  }
  return null;
}
export function productPayload(item: Product) {
  const {
    id,
    version,
    stockStatus,
    stockQuantity,
    images,
    authors,
    categories,
    brands,
    variations,
    attributes,
    ...data
  } = item;
  return {
    ...data,
    ...(id ? { id, version } : {}),
    imageIds: images.map((i) => i.id),
    authorIds: authors.map((a) => a.id),
    categoryIds: categories.map((c) => c.id),
    brandIds: brands.map((b) => b.id),
    attributes: attributes.map((a) => ({
      ...a,
      name: a.name.trim(),
      options: uniqueOptions(a.options),
    })),
    variations: variations.map(({ image, attributes: selected, ...rest }) => ({
      ...rest,
      imageId: image?.id ?? 0,
      attributes: Object.fromEntries(
        attributes.filter((a) => a.variation).map((a) => [a.name.trim(), selected[a.name]]),
      ),
    })),
  };
}

export function reviewFields(item: Product, t: PlusCopy) {
  const names = (values: Term[]) => values.map((v) => v.name).join(', ');
  const imageName = (i: Media) => i.title + ' (#' + i.id + ')';
  const flag = (value: boolean) => (value ? t.yes : t.no);
  return {
    [t.productName]: item.name,
    SKU: item.sku,
    [t.slug]: item.slug,
    [t.status]: statusLabels(t)[item.status],
    [t.type]: item.type === 'simple' ? t.simple : t.variable,
    [t.visibility]: visibilityLabels(t)[item.visibility],
    [t.featured]: flag(item.featured),
    [t.regularPrice]: item.regularPrice,
    [t.salePrice]: item.salePrice,
    [t.saleFrom]: item.saleFrom,
    [t.saleTo]: item.saleTo,
    [t.shortDescription]: item.shortDescription,
    [t.description]: item.description,
    [t.gallery]: item.images.map(imageName).join(', '),
    [t.categories]: names(item.categories),
    [t.authors]: names(item.authors),
    [t.brands]: names(item.brands),
    [t.weight]: item.weight,
    [t.length]: item.length,
    [t.width]: item.width,
    [t.height]: item.height,
    [t.shippingClass]: item.shippingClass,
    [t.manageStock]: flag(item.manageStock),
    [t.backordersSetting]: backorderLabels(t)[item.backorders],
    [t.attributes]: item.attributes
      .map((a) => a.name + ' (' + a.options.join(', ') + ')' + (a.variation ? ' ✓' : ''))
      .join('\n'),
    [t.variations]: item.variations
      .map((v) =>
        [
          v.sku,
          Object.values(v.attributes).join(' / '),
          v.regularPrice,
          v.salePrice,
          v.image ? imageName(v.image) : '',
          t.manageStock + ' ' + flag(v.manageStock),
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .join('\n'),
  };
}
