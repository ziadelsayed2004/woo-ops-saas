const brand = 'CodzHub WOO';
const logoPath = '/brand/CodzHub_WOO_32.png';
const storefront = 'https://wasatalbalad.store/';
const storePhone = '+201055455329';
const storePhoneLink = {
  label: `Call Wasat Al Balad Store at ${storePhone}`,
  href: `tel:${storePhone}`,
};
const storefrontContact = {
  label: 'Wasat Al Balad Store contact form',
  href: 'https://wasatalbalad.store/?page_id=17',
};
const projectLink = {
  label: 'CodzHub WOO project on GitHub',
  href: 'https://github.com/ziadelsayed2004/woo-ops-saas',
};
const storeProfiles = [
  'https://www.facebook.com/wasatalbaladstore',
  'https://www.instagram.com/wasatalbalad.store.eg/',
];

interface ContentLink {
  label: string;
  href: string;
}

interface PublicPageDefinition {
  path: string;
  label: string;
  heading: string;
  description: string;
  type: 'WebPage' | 'AboutPage' | 'ContactPage';
  paragraphs: readonly string[];
  links?: readonly ContentLink[];
}

const homePage: PublicPageDefinition = {
  path: '/',
  label: 'Overview',
  heading: brand,
  description:
    'CodzHub WOO is the WooCommerce operations workspace for Wasat Al Balad Store, with order management, spreadsheet exports, invoices and analytics.',
  type: 'WebPage',
  paragraphs: [
    'Store staff can work with synchronized WooCommerce orders and local manual orders. The workspace also supports shipping documents, finance reports and stock movements for authorized operators.',
    'The operational workspace and customer records require authorized account access. Sign in with a JavaScript-enabled browser to use the workspace.',
  ],
  links: [storePhoneLink],
};

const infoPages: readonly PublicPageDefinition[] = [
  {
    path: '/about',
    label: 'About',
    heading: 'About CodzHub WOO',
    description: 'Learn how Wasat Al Balad Store uses CodzHub WOO to run WooCommerce operations.',
    type: 'AboutPage',
    paragraphs: [
      'CodzHub WOO brings store operations together in a browser workspace. Staff can search WooCommerce orders, record local manual orders and generate spreadsheet exports, invoices and shipping documents.',
      'The standard WooCommerce connection reads store data. Owners can pair a separate stock bridge for confirmed receipts and withdrawals. Manual orders are recorded locally.',
    ],
    links: [projectLink, { label: 'Visit Wasat Al Balad Store', href: storefront }],
  },
  {
    path: '/contact',
    label: 'Contact',
    heading: 'Contact Wasat Al Balad Store',
    description: 'Public contact details for the store operating this CodzHub WOO workspace.',
    type: 'ContactPage',
    paragraphs: [
      'For store enquiries, call Wasat Al Balad Store or use its contact form. For workspace access and account permissions, contact your account administrator.',
    ],
    links: [storePhoneLink, storefrontContact],
  },
  {
    path: '/terms',
    label: 'Terms',
    heading: 'Terms of workspace use',
    description: 'Access rules and policy links for the Wasat Al Balad Store operations workspace.',
    type: 'WebPage',
    paragraphs: [
      'Use the workspace with the permission of the account owner. Keep login details and access codes private. Use order, customer and financial records only for your authorized store work.',
      'The policy below covers the separate Wasat Al Balad Store storefront. For questions about workspace access or handling of workspace data, contact your account administrator.',
    ],
    links: [
      {
        label: 'Storefront privacy policy',
        href: 'https://wasatalbalad.store/privacy-and-policy/',
      },
    ],
  },
];

const escapeMarkup = (value: string) =>
  value.replace(/[&<>"']/gu, (character) => {
    if (character === '&') return '&amp;';
    if (character === '<') return '&lt;';
    if (character === '>') return '&gt;';
    if (character === '"') return '&quot;';
    return '&#39;';
  });

const renderLink = ({ href, label }: ContentLink) =>
  `<a href="${escapeMarkup(href)}">${escapeMarkup(label)}</a>`;

const navigation = infoPages.map(({ path, label }) => renderLink({ href: path, label })).join(' ');

function renderBody(page: PublicPageDefinition) {
  const paragraphs = [page.description, ...page.paragraphs]
    .map((paragraph) => `<p>${escapeMarkup(paragraph)}</p>`)
    .join('\n');
  const links = page.links
    ? `\n<ul>${page.links.map((link) => `<li>${renderLink(link)}</li>`).join('')}</ul>`
    : '';
  return `<nav aria-label="Public pages"><a href="/"><img src="${logoPath}" width="24" height="24" alt=""> ${brand}</a> ${navigation}</nav>\n<main>\n<h1>${escapeMarkup(page.heading)}</h1>\n${paragraphs}${links}\n</main>`;
}

function renderJsonLd(page: PublicPageDefinition, canonical: string, origin: string) {
  const website = { '@id': `${origin}/#website` };
  const organization = { '@id': `${storefront}#organization` };
  const software = { '@id': `${origin}/#software` };
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        ...organization,
        name: 'Wasat Al Balad Store',
        alternateName: 'وسط البلد ستور',
        url: storefront,
        logo: 'https://wasatalbalad.store/wp-content/uploads/2026/08/logo.svg',
        telephone: storePhone,
        sameAs: storeProfiles,
      },
      {
        '@type': 'WebSite',
        ...website,
        name: brand,
        url: `${origin}/`,
        inLanguage: ['en', 'ar'],
        publisher: organization,
      },
      {
        '@type': 'SoftwareApplication',
        ...software,
        name: brand,
        url: `${origin}/`,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web browser',
        sameAs: projectLink.href,
      },
      {
        '@type': page.type,
        '@id': canonical,
        name: page.heading,
        description: page.description,
        inLanguage: 'en',
        isPartOf: website,
        mainEntity: page.type === 'ContactPage' ? organization : software,
      },
    ],
  }).replace(/</gu, '\\u003c');
}

function renderPage(page: PublicPageDefinition, origin: string) {
  const canonical = new URL(page.path, origin).href;
  const markdownPath = page.path === '/' ? '/index.md' : `${page.path}.md`;
  const title = page.path === '/' ? brand : page.heading;
  const head = [
    `<meta name="description" content="${escapeMarkup(page.description)}">`,
    `<link rel="canonical" href="${escapeMarkup(canonical)}">`,
    `<link rel="alternate" type="text/markdown" href="${markdownPath}">`,
    '<link rel="describedby" href="/llms.txt">',
    `<script type="application/ld+json">${renderJsonLd(page, canonical, origin)}</script>`,
  ].join('\n');
  const body = renderBody(page);
  const markdown = [
    `# ${page.heading}`,
    page.description,
    ...page.paragraphs,
    ...(page.links
      ? [page.links.map(({ href, label }) => `- [${label}](${href})`).join('\n')]
      : []),
    ...(page.path === '/'
      ? [
          infoPages
            .map(({ path, label }) => `[${label}](${new URL(path, origin).href})`)
            .join(' | '),
        ]
      : []),
  ].join('\n\n');
  const html = [
    '<!doctype html>',
    '<html lang="en"><head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeMarkup(title)}</title>`,
    `<link rel="icon" href="${logoPath}" type="image/png">`,
    '<style>html{color-scheme:light dark}body{max-width:44rem;margin:2rem auto;padding:0 1rem;font:1rem/1.55 system-ui,sans-serif}nav a{margin-inline-end:.65rem}nav img{vertical-align:middle}</style>',
    head,
    '</head><body>',
    body,
    '</body></html>',
  ].join('\n');
  return {
    path: page.path,
    title,
    description: page.description,
    canonical,
    markdownPath,
    markdown: `${markdown}\n`,
    html,
    head,
    body,
  };
}

export function createPublicContent(webPublicUrl: string, workspacePaths: readonly string[] = []) {
  const publicUrl = new URL(webPublicUrl);
  if (publicUrl.protocol !== 'http:' && publicUrl.protocol !== 'https:') {
    throw new Error('PUBLIC_WEB_URL_INVALID');
  }
  const { origin } = publicUrl;
  const homepage = renderPage(homePage, origin);
  const pages = [homepage, ...infoPages.map((page) => renderPage(page, origin))];
  const llmsTxt = [
    `# ${brand}`,
    '',
    `> ${homePage.description}`,
    '',
    '## Public documentation',
    '',
    ...pages.map(
      (page) =>
        `- [${page.title}](${new URL(page.markdownPath, origin).href}): ${page.description}`,
    ),
    '',
  ].join('\n');
  const robotsTxt = [
    'User-agent: *',
    'Content-Signal: search=yes, ai-train=no',
    'Disallow: /api/',
    ...workspacePaths.map((path) => `Disallow: ${path}`),
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
  const sitemapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...pages.map(({ canonical }) => `  <url><loc>${escapeMarkup(canonical)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');

  function renderShell(indexHtml: string, body: string, head: string) {
    return indexHtml
      .replace(/<html\b[^>]*>/iu, '<html lang="en">')
      .replace('</head>', () => `${head}\n</head>`)
      .replace(
        '<div id="root"></div>',
        () => `<div id="root"><div class="public-info">${body}</div></div>`,
      );
  }

  function renderHomepage(indexHtml?: string) {
    if (!indexHtml?.includes('<div id="root"></div>')) return homepage.html;
    return renderShell(indexHtml, homepage.body, homepage.head);
  }

  function renderWorkspace(indexHtml: string, title: string) {
    const heading = escapeMarkup(title);
    const body = `<main><h1>${heading}</h1><p>Sign in to CodzHub WOO with JavaScript enabled to use this workspace.</p><a href="/">Home</a></main>`;
    return renderShell(indexHtml, body, '<meta name="robots" content="noindex">');
  }

  return { origin, pages, renderHomepage, renderWorkspace, llmsTxt, robotsTxt, sitemapXml };
}
