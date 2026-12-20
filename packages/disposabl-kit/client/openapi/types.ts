export interface OpenApiJsonSchema {
  type?: string | string[]
  const?: unknown
  enum?: unknown[]
  format?: string
  pattern?: string
  contentEncoding?: string
  description?: string
  items?: OpenApiJsonSchema
  properties?: Record<string, OpenApiJsonSchema>
  required?: string[]
  additionalProperties?: boolean | OpenApiJsonSchema
  anyOf?: OpenApiJsonSchema[]
  oneOf?: OpenApiJsonSchema[]
  nullable?: boolean
  default?: unknown
}

export interface OpenApiParameter {
  name: string
  in: 'query' | 'header' | 'path' | 'cookie'
  required?: boolean
  description?: string
  schema?: OpenApiJsonSchema
}

export interface OpenApiMediaType {
  schema?: OpenApiJsonSchema
  example?: unknown
}

export interface OpenApiRequestBody {
  required?: boolean
  description?: string
  content: Record<string, OpenApiMediaType>
}

export interface OpenApiResponse {
  description: string
  content?: Record<string, OpenApiMediaType>
}

export interface OpenApiOperationObject {
  operationId: string
  summary?: string
  description?: string
  tags?: string[]
  parameters?: OpenApiParameter[]
  requestBody?: OpenApiRequestBody
  responses: Record<string, OpenApiResponse>
  security?: Array<Record<string, string[]>>
  'x-disposabl-kind'?: 'query' | 'mutation' | 'action'
  'x-disposabl-scope'?: string
  'x-disposabl-destructive'?: boolean
}

export type OpenApiHttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete'

export type OpenApiPathItem = Partial<Record<OpenApiHttpMethod, OpenApiOperationObject>>

export interface OpenApiSpec {
  openapi: '3.1.0'
  info: {
    title: string
    version: string
    description?: string
  }
  servers?: Array<{ url: string; description?: string }>
  tags?: Array<{ name: string; description?: string }>
  security?: Array<Record<string, string[]>>
  components?: {
    securitySchemes?: Record<
      string,
      {
        type: 'http' | 'apiKey' | 'oauth2' | 'openIdConnect'
        scheme?: string
        bearerFormat?: string
        description?: string
      }
    >
  }
  paths: Record<string, OpenApiPathItem>
}

export interface OpenApiEndpointItem {
  id: string
  operationId: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  tag: string
  summary: string
  description: string
  scope: string
  kind?: 'query' | 'mutation' | 'action'
  destructive: boolean
  parameters: OpenApiParameter[]
  requestSchema?: OpenApiJsonSchema
  responseSchema?: OpenApiJsonSchema
  responses: Array<{ status: string; description: string; schema?: OpenApiJsonSchema }>
}

export interface OpenApiTagGroup {
  tag: string
  label: string
  endpoints: OpenApiEndpointItem[]
}

export interface OpenApiDocument {
  appName: string
  version: string
  description: string
  serverUrl?: string
  totalEndpoints: number
  methods: Array<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>
  groups: OpenApiTagGroup[]
  spec: OpenApiSpec
}
