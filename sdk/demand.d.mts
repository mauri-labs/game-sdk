/**
 * Signed format-1 public package catalog. `catalog` is the exact UTF-8 JSON
 * string of this shape. `requires` lists catalog-level feature or package ids.
 * Each package lists `depends`, `files` with `bytes` and `sha256`, and optional
 * `chunks` of `bytes` and `sha256`.
 */
export interface DemandCatalog {
  format: 1
  id: string
  version: 1
  requires: string[]
  packages: DemandPackage[]
}

export interface DemandPackage {
  id: string
  kind: string
  quality: string
  access: 'public'
  depends: string[]
  files: DemandFile[]
}

export interface DemandFile {
  path: string
  bytes: number
  sha256: string
  chunks?: DemandChunk[]
}

export interface DemandChunk {
  bytes: number
  sha256: string
}

/** CacheStorage `Cache`, or a compatible adapter with `get` and `put`. */
export type DemandCache = Cache | DemandCacheAdapter

export interface DemandCacheAdapter {
  get(request: RequestInfo | URL): Promise<Response | undefined>
  put(request: RequestInfo | URL, response: Response): Promise<void>
}

export interface DemandOptions {
  base: string
  id: string
  /** Ed25519 raw public key from the trusted build, as a typed byte array. */
  key: Uint8Array
  /**
   * Exact UTF-8 signed string. JSON is the signed format-1 public package
   * catalog: `requires`, package `depends`, `files`, and optional `chunks` of
   * `bytes` and `sha256`. See {@link DemandCatalog}.
   */
  catalog: string
  /** Signature bytes over the exact UTF-8 `catalog` string. */
  signature: Uint8Array
  packages: string[]
  features: string[]
  cache?: DemandCache
  fetch?: typeof fetch
}

export interface DemandResourceOptions {
  headers?: HeadersInit
  signal?: AbortSignal
}

export interface DemandHandle {
  resource(
    path: string,
    options?: DemandResourceOptions,
  ): Promise<Response>
}

export function openDemand(options: DemandOptions): Promise<DemandHandle>
