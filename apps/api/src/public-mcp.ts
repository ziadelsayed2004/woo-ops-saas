import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';

const endpointPath = '/mcp';
const currentVersion = '2026-07-28';
const legacyVersions: readonly string[] = ['2025-11-25', '2025-06-18'];
const supportedVersions = [currentVersion, ...legacyVersions];
const serverInfo = {
  name: 'store.wasatalbalad.ops/public-information',
  title: 'CodzHub WOO public information',
  version: '1.0.0',
};
const capabilities = { resources: {} };
const instructions = 'Use the listed resources for public information about CodzHub WOO.';
const protocolVersionKey = 'io.modelcontextprotocol/protocolVersion';
const clientCapabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';

const objectSchema = z.record(z.string(), z.unknown());
const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string().min(1),
  params: objectSchema.optional(),
});
const initializeSchema = z.object({
  protocolVersion: z.string(),
  capabilities: objectSchema,
  clientInfo: z.object({ name: z.string(), version: z.string() }),
});

type PublicMcpPage = {
  path: string;
  title: string;
  description: string;
  markdown: string;
};

function sendError(
  response: Response,
  status: number,
  id: string | number | undefined,
  code: number,
  message: string,
  data?: unknown,
) {
  response.status(status).json({ jsonrpc: '2.0', id, error: { code, message, data } });
}

function decodeNameHeader(header: string | undefined) {
  const encoded = header?.match(/^=\?base64\?([A-Za-z0-9+/]+={0,2})\?=$/u);
  return encoded ? Buffer.from(encoded[1]!, 'base64').toString('utf8') : header;
}

export function registerPublicMcp(
  app: Express,
  { origin, resources }: { origin: string; resources: readonly PublicMcpPage[] },
) {
  const publicUrl = new URL(origin);
  const publicOrigin = publicUrl.origin;
  const endpoint = new URL(endpointPath, publicOrigin).href;
  const serverCardType = 'application/mcp-server-card+json';
  const serverCardPath = '/mcp/server-card';
  const card = {
    // The Server Card extension prescribes this URL. Its v1 schema is still pre-release.
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    ...serverInfo,
    description: 'Read product information, contact details, and terms for CodzHub WOO.',
    websiteUrl: new URL('/', publicOrigin).href,
    remotes: [
      { type: 'streamable-http', url: endpoint, supportedProtocolVersions: supportedVersions },
    ],
  };
  const legacyCard = {
    ...card,
    // These fields let consumers of the original well-known proposal discover the same server.
    serverInfo,
    protocolVersion: legacyVersions[0],
    transport: { type: 'streamable-http', endpoint },
    capabilities,
  };
  const catalog = {
    specVersion: '0.9',
    entries: [
      {
        identifier: 'urn:air:' + publicUrl.hostname + ':mcp:public-information',
        type: serverCardType,
        url: new URL(serverCardPath, publicOrigin).href,
      },
    ],
  };
  const discoveryDocuments = [
    { path: '/.well-known/mcp/server-card.json', type: 'application/json', body: legacyCard },
    { path: serverCardPath, type: serverCardType, body: card },
    { path: '/.well-known/ai-catalog.json', type: 'application/ai-catalog+json', body: catalog },
  ];
  const discoveryHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
    'Access-Control-Expose-Headers': 'ETag',
    'Cache-Control': 'public, max-age=3600',
  };
  for (const { path, type, body } of discoveryDocuments) {
    app.get(path, (_request, response) => {
      response.set(discoveryHeaders).type(type).json(body);
    });
    app.options(path, (_request, response) => {
      response.set(discoveryHeaders).status(204).end();
    });
  }

  const documents = [
    ...resources.map((page) => ({
      uri: new URL(page.path, publicOrigin).href,
      name: page.title,
      description: page.description,
      mimeType: 'text/markdown',
      text: page.markdown,
    })),
    {
      uri: 'mcp://server-card.json',
      name: 'MCP Server Card',
      description: 'MCP endpoint and discovery metadata.',
      mimeType: 'application/json',
      text: JSON.stringify(legacyCard),
    },
  ];
  const list = documents.map(({ uri, name, description, mimeType }) => ({
    uri,
    name,
    description,
    mimeType,
  }));
  const documentsByUri = new Map(documents.map((document) => [document.uri, document]));

  const checkRequest: RequestHandler = (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const requestOrigin = request.get('Origin');
    if (requestOrigin !== undefined && requestOrigin !== publicOrigin) {
      sendError(response, 403, undefined, -32600, 'Origin not allowed');
    } else if (!request.is('application/json')) {
      sendError(response, 415, undefined, -32600, 'Content-Type must be application/json');
    } else if (!request.accepts('application/json')) {
      sendError(response, 406, undefined, -32600, 'Accept must allow application/json');
    } else {
      next();
    }
  };

  const handleRequest: RequestHandler = (request, response) => {
    const parsed = messageSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(response, 400, undefined, -32600, 'Invalid Request');
      return;
    }
    const { id, method, params } = parsed.data;
    const versionHeader = request.get('MCP-Protocol-Version');
    const metadata = objectSchema.safeParse(params?._meta);
    const declaredVersion = metadata.data?.[protocolVersionKey];
    const modern = declaredVersion !== undefined || versionHeader === currentVersion;

    if (versionHeader !== undefined && !supportedVersions.includes(versionHeader)) {
      sendError(response, 400, id, -32022, 'Unsupported protocol version', {
        supported: supportedVersions,
        requested: versionHeader,
      });
      return;
    }
    if (modern) {
      if (
        typeof declaredVersion !== 'string' ||
        !objectSchema.safeParse(metadata.data?.[clientCapabilitiesKey]).success
      ) {
        sendError(response, 400, id, -32602, 'Required MCP request metadata is missing');
        return;
      }
      if (
        versionHeader !== declaredVersion ||
        request.get('Mcp-Method') !== method ||
        (method === 'resources/read' && decodeNameHeader(request.get('Mcp-Name')) !== params?.uri)
      ) {
        sendError(response, 400, id, -32020, 'MCP request headers do not match the body');
        return;
      }
      if (declaredVersion !== currentVersion) {
        sendError(response, 400, id, -32022, 'Unsupported protocol version', {
          supported: supportedVersions,
          requested: declaredVersion,
        });
        return;
      }
    } else if (versionHeader === undefined && method !== 'initialize') {
      sendError(response, 400, id, -32020, 'MCP-Protocol-Version header is required');
      return;
    }

    if (id === undefined) {
      if (
        !modern &&
        (method === 'notifications/initialized' || method === 'notifications/cancelled')
      ) {
        response.status(202).end();
      } else {
        sendError(response, 400, undefined, -32600, 'Unsupported notification');
      }
      return;
    }

    const sendResult = (result: object, cacheable = false) => {
      const resultMetadata = modern
        ? {
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
            ...(cacheable ? { ttlMs: 300_000, cacheScope: 'public' } : {}),
          }
        : {};
      response.json({ jsonrpc: '2.0', id, result: { ...result, ...resultMetadata } });
    };

    if (method === 'initialize' && !modern) {
      const init = initializeSchema.safeParse(params);
      if (!init.success) {
        sendError(response, 400, id, -32602, 'Invalid initialization parameters');
        return;
      }
      const version = init.data.protocolVersion;
      sendResult({
        protocolVersion: legacyVersions.includes(version) ? version : legacyVersions[0],
        capabilities,
        serverInfo,
        instructions,
      });
      return;
    }

    switch (method) {
      case 'ping':
        sendResult({});
        return;
      case 'server/discover':
        if (modern) {
          sendResult({ supportedVersions, capabilities, instructions }, true);
          return;
        }
        break;
      case 'resources/list':
      case 'resources/templates/list':
        if (params?.cursor !== undefined) {
          sendError(response, 400, id, -32602, 'Unknown cursor');
          return;
        }
        sendResult(
          method === 'resources/list' ? { resources: list } : { resourceTemplates: [] },
          true,
        );
        return;
      case 'resources/read': {
        const uri = params?.uri;
        if (typeof uri !== 'string') {
          sendError(response, 400, id, -32602, 'Resource URI is required');
          return;
        }
        const document = documentsByUri.get(uri);
        if (!document) {
          sendError(
            response,
            modern ? 400 : 200,
            id,
            modern ? -32602 : -32002,
            'Resource not found',
          );
          return;
        }
        sendResult({ contents: [{ uri, mimeType: document.mimeType, text: document.text }] }, true);
        return;
      }
    }
    sendError(response, modern ? 404 : 200, id, -32601, 'Method not found');
  };

  const handleBodyError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    const status = (error as { status?: number })?.status;
    switch (status) {
      case 400:
        sendError(response, 400, undefined, -32700, 'Parse error');
        return;
      case 413:
        sendError(response, 413, undefined, -32600, 'Request is too large');
        return;
      case 415:
        sendError(response, 415, undefined, -32600, 'Unsupported request encoding');
        return;
      default:
        next(error);
    }
  };

  app.post(
    endpointPath,
    checkRequest,
    express.json({ limit: '8kb', inflate: false }),
    handleRequest,
    handleBodyError,
  );
  app.all(endpointPath, (request, response) => {
    response.set('Cache-Control', 'no-store');
    const requestOrigin = request.get('Origin');
    if (requestOrigin !== undefined && requestOrigin !== publicOrigin) {
      sendError(response, 403, undefined, -32600, 'Origin not allowed');
      return;
    }
    response.set('Allow', 'POST').status(405).end();
  });
}
