import type {
  OpenApiDocument,
  OpenApiEndpointItem,
  OpenApiHttpMethod,
  OpenApiJsonSchema,
  OpenApiSpec,
  OpenApiTagGroup,
} from './types'

const ID_DESC = /^ID of a document in "(.+)"$/
const METHOD_ORDER: Record<string, number> = { GET: 0, POST: 1, PUT: 2, PATCH: 3, DELETE: 4 }
const HTTP_METHODS: readonly OpenApiHttpMethod[] = ['get', 'post', 'put', 'patch', 'delete']

export function formatTagLabel(tag: string): string {
  return tag
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export function formatSchemaType(schema?: OpenApiJsonSchema): string {
  if (!schema) return 'any'
  if (schema.const !== undefined) return JSON.stringify(schema.const)
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum.map((v) => JSON.stringify(v)).join(' | ')
  }
  const union = schema.anyOf ?? schema.oneOf
  if (Array.isArray(union) && union.length > 0) {
    return union.map((item) => formatSchemaType(item)).join(' | ')
  }
  if (Array.isArray(schema.type)) {
    return schema.type.join(' | ')
  }
  if (schema.type === 'string') {
    if (schema.format === 'int64') return 'int64'
    if (schema.contentEncoding === 'base64') return 'bytes (base64)'
    const idMatch = typeof schema.description === 'string' ? ID_DESC.exec(schema.description) : null
    if (idMatch) return `id<${idMatch[1]}>`
    return 'string'
  }
  if (schema.type === 'array') {
    return `${formatSchemaType(schema.items)}[]`
  }
  if (schema.type === 'object') {
    if (!schema.properties && typeof schema.additionalProperties === 'object' && schema.additionalProperties) {
      return `Record<string, ${formatSchemaType(schema.additionalProperties)}>`
    }
    return 'object'
  }
  return schema.type ?? 'any'
}

export function buildExampleValue(schema?: OpenApiJsonSchema, depth = 0): unknown {
  if (!schema || depth > 4) return null
  if (schema.default !== undefined) return schema.default
  if (schema.const !== undefined) return schema.const
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0]
  const union = schema.anyOf ?? schema.oneOf
  if (Array.isArray(union) && union.length > 0) {
    const preferred = union.find((item) => item.type !== 'null') ?? union[0]
    return buildExampleValue(preferred, depth + 1)
  }
  const primaryType = Array.isArray(schema.type)
    ? schema.type.find((t) => t !== 'null') ?? schema.type[0]
    : schema.type
  switch (primaryType) {
    case 'null':
      return null
    case 'boolean':
      return true
    case 'integer':
    case 'number':
      return 0
    case 'string': {
      if (schema.format === 'int64') return '0'
      if (schema.contentEncoding === 'base64') return 'SGVsbG8='
      const idMatch = typeof schema.description === 'string' ? ID_DESC.exec(schema.description) : null
      if (idMatch) return `${idMatch[1]}_id`
      return 'string'
    }
    case 'array':
      return schema.items ? [buildExampleValue(schema.items, depth + 1)] : []
    case 'object': {
      if (schema.properties) {
        const out: Record<string, unknown> = {}
        const required = new Set(schema.required ?? [])
        for (const [key, prop] of Object.entries(schema.properties)) {
          if (depth === 0 || required.has(key) || Object.keys(out).length < 4) {
            out[key] = buildExampleValue(prop, depth + 1)
          }
        }
        return out
      }
      if (typeof schema.additionalProperties === 'object' && schema.additionalProperties) {
        return { key: buildExampleValue(schema.additionalProperties, depth + 1) }
      }
      return {}
    }
    default:
      return {}
  }
}

export function buildExampleInput(endpoint: OpenApiEndpointItem): Record<string, unknown> {
  if (endpoint.method === 'GET') {
    const out: Record<string, unknown> = {}
    for (const param of endpoint.parameters) {
      if (param.required || Object.keys(out).length < 3) {
        out[param.name] = buildExampleValue(param.schema, 1)
      }
    }
    return out
  }
  const example = buildExampleValue(endpoint.requestSchema, 0)
  return example && typeof example === 'object' && !Array.isArray(example)
    ? (example as Record<string, unknown>)
    : {}
}

export function formatQueryUrl(path: string, values: Record<string, unknown>, origin = ''): string {
  const base = `${origin.replace(/\/+$/, '')}${path}`
  const entries = Object.entries(values).filter(([, value]) => value !== undefined && value !== '')
  if (entries.length === 0) return base
  const params = new URLSearchParams()
  for (const [key, value] of entries) {
    params.set(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return `${base}?${params.toString()}`
}

export function buildCurlSnippet(endpoint: OpenApiEndpointItem, origin = 'https://your-app.convex.site'): string {
  const base = origin.replace(/\/+$/, '')
  const input = buildExampleInput(endpoint)
  if (endpoint.method === 'GET') {
    const url = formatQueryUrl(endpoint.path, input, base)
    return [
      `curl -X GET "${url}" \\`,
      `  -H "Authorization: Bearer $API_KEY"`,
    ].join('\n')
  }
  const body = JSON.stringify(input, null, 2)
  return [
    `curl -X ${endpoint.method} "${base}${endpoint.path}" \\`,
    `  -H "Authorization: Bearer $API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${body}'`,
  ].join('\n')
}

export function buildFetchSnippet(endpoint: OpenApiEndpointItem, origin = 'https://your-app.convex.site'): string {
  const base = origin.replace(/\/+$/, '')
  const input = buildExampleInput(endpoint)
  if (endpoint.method === 'GET') {
    const url = formatQueryUrl(endpoint.path, input, base)
    return [
      `const response = await fetch("${url}", {`,
      `  headers: {`,
      `    Authorization: \`Bearer \${process.env.API_KEY}\`,`,
      `  },`,
      `})`,
      `const data = await response.json()`,
    ].join('\n')
  }
  const body = JSON.stringify(input, null, 2).replace(/\n/g, '\n  ')
  return [
    `const response = await fetch("${base}${endpoint.path}", {`,
    `  method: "${endpoint.method}",`,
    `  headers: {`,
    `    Authorization: \`Bearer \${process.env.API_KEY}\`,`,
    `    "Content-Type": "application/json",`,
    `  },`,
    `  body: JSON.stringify(${body}),`,
    `})`,
    `const data = await response.json()`,
  ].join('\n')
}

export function buildPythonSnippet(endpoint: OpenApiEndpointItem, origin = 'https://your-app.convex.site'): string {
  const base = origin.replace(/\/+$/, '')
  const input = buildExampleInput(endpoint)
  if (endpoint.method === 'GET') {
    const hasParams = Object.keys(input).length > 0
    return [
      `import os, requests`,
      ``,
      `response = requests.get(`,
      `    "${base}${endpoint.path}",`,
      `    headers={"Authorization": f"Bearer {os.environ['API_KEY']}"},`,
      ...(hasParams ? [`    params=${JSON.stringify(input)},`] : []),
      `)`,
      `data = response.json()`,
    ].join('\n')
  }
  return [
    `import os, requests`,
    ``,
    `response = requests.${endpoint.method.toLowerCase()}(`,
    `    "${base}${endpoint.path}",`,
    `    headers={"Authorization": f"Bearer {os.environ['API_KEY']}"},`,
    `    json=${JSON.stringify(input, null, 4)},`,
    `)`,
    `data = response.json()`,
  ].join('\n')
}

export function parseOpenApiSpec(spec: OpenApiSpec): OpenApiDocument {
  const byTag = new Map<string, OpenApiEndpointItem[]>()
  const methodSet = new Set<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>()

  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    if (!pathItem) continue
    for (const m of HTTP_METHODS) {
      const op = pathItem[m]
      if (!op) continue
      const method = m.toUpperCase() as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
      methodSet.add(method)
      const derivedTag = path.replace(/^\/api\//, '').split('/')[0] || 'general'
      const tag = op.tags?.[0] || derivedTag
      const requestSchema = op.requestBody?.content?.['application/json']?.schema
      const responseSchema = op.responses?.['200']?.content?.['application/json']?.schema
      const responses = Object.entries(op.responses ?? {}).map(([status, resp]) => ({
        status,
        description: resp.description,
        schema: resp.content?.['application/json']?.schema,
      }))
      const item: OpenApiEndpointItem = {
        id: `${m}-${op.operationId || path.replace(/[^a-zA-Z0-9]+/g, '-')}`,
        operationId: op.operationId || `${m}_${path.replace(/^\/+/, '').replaceAll('/', '_')}`,
        method,
        path,
        tag,
        summary: op.summary || op.description || path,
        description: op.description || op.summary || '',
        scope: op['x-disposabl-scope'] || op.operationId,
        kind: op['x-disposabl-kind'],
        destructive: Boolean(op['x-disposabl-destructive']),
        parameters: op.parameters ?? [],
        requestSchema,
        responseSchema,
        responses,
      }
      const list = byTag.get(tag) ?? []
      list.push(item)
      byTag.set(tag, list)
    }
  }

  const groups: OpenApiTagGroup[] = [...byTag.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, endpoints]) => ({
      tag,
      label: formatTagLabel(tag),
      endpoints: endpoints.sort((a, b) => a.path.localeCompare(b.path) || (METHOD_ORDER[a.method] ?? 9) - (METHOD_ORDER[b.method] ?? 9)),
    }))

  const totalEndpoints = groups.reduce((sum, g) => sum + g.endpoints.length, 0)
  const methods = [...methodSet].sort((a, b) => (METHOD_ORDER[a] ?? 9) - (METHOD_ORDER[b] ?? 9))

  return {
    appName: spec.info?.title?.replace(/\s+API$/i, '') || 'App',
    version: spec.info?.version || '1.0.0',
    description: spec.info?.description || 'HTTP API reference.',
    serverUrl: spec.servers?.[0]?.url,
    totalEndpoints,
    methods,
    groups,
    spec,
  }
}

function renderSchemaBullets(schema?: OpenApiJsonSchema, indent = ''): string[] {
  if (!schema) return []
  if (schema.type === 'object' && schema.properties) {
    const req = new Set(schema.required ?? [])
    const lines: string[] = []
    for (const [key, prop] of Object.entries(schema.properties)) {
      const typeLabel = formatSchemaType(prop)
      const reqTag = req.has(key) ? ' *(required)*' : ''
      const desc = prop.description ? ` — ${prop.description}` : ''
      lines.push(`${indent}- \`${key}\` (\`${typeLabel}\`)${reqTag}${desc}`)
      if (prop.type === 'object' && prop.properties && indent.length < 6) {
        lines.push(...renderSchemaBullets(prop, `${indent}  `))
      }
    }
    return lines
  }
  return [`${indent}- Type: \`${formatSchemaType(schema)}\``]
}

export function formatEndpointMarkdown(endpoint: OpenApiEndpointItem, origin = 'https://your-app.convex.site'): string {
  const lines: string[] = [
    `### \`${endpoint.method} ${endpoint.path}\``,
    '',
  ]
  if (endpoint.description) {
    lines.push(endpoint.description, '')
  }
  lines.push(`- **Operation ID:** \`${endpoint.operationId}\``)
  lines.push(`- **Scope:** \`${endpoint.scope}\``)
  if (endpoint.destructive) lines.push(`- **Destructive:** Yes`)
  lines.push('')

  if (endpoint.parameters.length > 0) {
    lines.push('#### Query Parameters', '')
    for (const p of endpoint.parameters) {
      const reqTag = p.required ? ' *(required)*' : ''
      const desc = p.description ? ` — ${p.description}` : ''
      lines.push(`- \`${p.name}\` (\`${formatSchemaType(p.schema)}\`)${reqTag}${desc}`)
    }
    lines.push('')
  }

  if (endpoint.requestSchema?.properties && Object.keys(endpoint.requestSchema.properties).length > 0) {
    lines.push('#### Request Body (`application/json`)', '')
    lines.push(...renderSchemaBullets(endpoint.requestSchema), '')
  }

  if (endpoint.responseSchema) {
    lines.push('#### Response (`200 OK`)', '')
    lines.push(...renderSchemaBullets(endpoint.responseSchema), '')
  }

  lines.push('#### Example', '', '```bash', buildCurlSnippet(endpoint, origin), '```')
  return lines.join('\n')
}

export function formatOpenApiMarkdown(spec: OpenApiSpec, origin = 'https://your-app.convex.site'): string {
  const doc = parseOpenApiSpec(spec)
  const lines: string[] = [
    `# ${spec.info.title}`,
    '',
    spec.info.description || `OpenAPI ${spec.openapi} reference for ${doc.appName}.`,
    '',
    `- **OpenAPI Version:** \`${spec.openapi}\``,
    `- **API Version:** \`${doc.version}\``,
    `- **Machine-readable spec:** \`/openapi.json\``,
    `- **Authentication:** \`Authorization: Bearer <api_key>\``,
    `- **Endpoints:** ${doc.totalEndpoints}`,
    '',
  ]

  for (const group of doc.groups) {
    lines.push(`## ${group.label}`, '')
    for (const endpoint of group.endpoints) {
      lines.push(formatEndpointMarkdown(endpoint, origin), '')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}
