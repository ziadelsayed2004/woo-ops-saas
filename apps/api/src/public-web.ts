import express, { type Express } from 'express';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { createPublicContent } from './public-content.js';

// Match actual App views and the Woo authorization callback without catching arbitrary subpaths.
const workspaceTitles = {
  '/orders': 'Orders',
  '/overview': 'Overview',
  '/manual': 'Manual orders',
  '/manual-create': 'Create a manual order',
  '/catalog': 'Products and inventory',
  '/finance': 'Finance',
  '/woo-plus': 'Store management',
  '/analytics': 'Analytics',
  '/exports': 'Exports',
  '/connections': 'Store connections',
  '/connections/woocommerce/callback': 'WooCommerce connection',
  '/field-mappings': 'Field mappings',
  '/settings': 'Settings',
  '/crm': 'CRM',
  '/members': 'Customers',
  '/operations': 'Operations',
  '/users': 'Users and permissions',
};
export const workspacePaths = Object.keys(workspaceTitles);

const notFound = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found | CodzHub WOO</title>
</head><body><main><h1>Page not found</h1><p><a href="/">Return to CodzHub WOO</a></p></main></body></html>`;

export function registerPublicWeb(
  app: Express,
  site: ReturnType<typeof createPublicContent>,
  webDistDirectory: string | undefined,
): void {
  const indexHtml = webDistDirectory
    ? readFileSync(resolve(webDistDirectory, 'index.html'), 'utf8')
    : undefined;
  const homepageHtml = site.renderHomepage(indexHtml);

  for (const page of site.pages) {
    const html = page.path === '/' ? homepageHtml : page.html;
    app.get(page.path, (request, response) => {
      response.vary('Accept').set('Cache-Control', 'no-cache');
      response.set(
        'Link',
        `<${page.markdownPath}>; rel="alternate"; type="text/markdown", ` +
          '</llms.txt>; rel="describedby"; type="text/plain", ' +
          '</.well-known/mcp/server-card.json>; rel="service-desc"; type="application/json", ' +
          '</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/ai-catalog+json"',
      );
      const format = request.accepts(['html', 'text/markdown']);
      if (format === 'text/markdown') return response.type('text/markdown').send(page.markdown);
      if (format === 'html') return response.type('html').send(html);
      return response.status(406).type('text/plain').send('Available formats: HTML and Markdown.');
    });
    app.get(page.markdownPath, (_request, response) => {
      response
        .set('Cache-Control', 'no-cache')
        .set('Link', `<${page.canonical}>; rel="canonical"`)
        .type('text/markdown')
        .send(page.markdown);
    });
  }

  app.get('/sitemap.xml', (_request, response) => {
    response.set('Cache-Control', 'no-cache').type('application/xml').send(site.sitemapXml);
  });
  app.get('/robots.txt', (_request, response) => {
    response.set('Cache-Control', 'no-cache').type('text/plain').send(site.robotsTxt);
  });
  app.get('/llms.txt', (_request, response) => {
    response.set('Cache-Control', 'no-cache').type('text/plain').send(site.llmsTxt);
  });
  app.get('/index.html', (_request, response) => response.redirect(308, '/'));

  if (webDistDirectory && indexHtml) {
    for (const [path, title] of Object.entries(workspaceTitles)) {
      const html = site.renderWorkspace(indexHtml, title);
      app.get(path, (_request, response) => {
        response
          .set('Cache-Control', 'no-cache')
          .set('X-Robots-Tag', 'noindex')
          .type('html')
          .send(html);
      });
    }
    app.use(
      express.static(webDistDirectory, {
        dotfiles: 'deny',
        index: false,
        setHeaders(response, filePath) {
          // Vite hashes files in assets/, so repeat visits can reuse them across deployments.
          if (
            /[\\/]assets[\\/][^\\/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|ttf|svg|png|webp)$/u.test(
              filePath,
            )
          ) {
            response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            response.setHeader('Cache-Control', 'no-cache');
          }
        },
        redirect: false,
      }),
    );
  }

  app.get('/{*splat}', (request, response, next) => {
    if (/^\/api(?:\/|$)/iu.test(request.path)) return next();
    return response
      .status(404)
      .set('Cache-Control', 'no-cache')
      .set('X-Robots-Tag', 'noindex')
      .type('html')
      .send(notFound);
  });
}
