# Demand loader

The Game SDK demand loader reads an already-signed public chunk catalog and serves verified file bytes to the browser. Packaging and catalog signing happen in a trusted build outside this loader. The SDK consumes the catalog string, the signature, and the pinned public key as given.

The loader performs WebCrypto verification in the browser. It fetches gzip blocks on demand. It waits on the current open, cache, and fetch work, with no polling for catalog, cache, or network updates.

Types for this API live in `sdk/demand.d.mts`.

## Open a catalog

```js
import {openDemand} from './demand.mjs'

const demand = await openDemand({
  base,
  id,
  key,
  catalog,
  signature,
  packages,
  features,
  cache,
  fetch
})

const response = await demand.resource(path, {headers, signal})
```

`openDemand({base, id, key, catalog, signature, packages, features, cache, fetch})` returns a promise that resolves to `{resource}`. `resource(path, {headers, signal} = {})` returns `Promise<Response>`.

| Argument | Role |
| --- | --- |
| `base` | URL prefix for published gzip blocks |
| `id` | Expected catalog identifier |
| `key` | Pinned Ed25519 public key as a `Uint8Array` of raw bytes |
| `catalog` | Exact UTF-8 catalog string |
| `signature` | `Uint8Array` of Ed25519 signature bytes over that catalog string |
| `packages` | Package ids requested for this open |
| `features` | Feature names available to this open |
| `cache` | Optional `CacheStorage` `Cache`, or an adapter with `get` and `put` |
| `fetch` | Optional `fetch` implementation |

Supply `key` as the raw Ed25519 public key byte array from the trusted build. The signature covers the exact UTF-8 encoding of the `catalog` string. Any change to that string, including whitespace, fails verification.

`openDemand` authenticates and validates the catalog before any network request. A failed signature, a key mismatch, or a catalog that fails validation rejects the open. The loader issues no block fetch before that authentication succeeds.

Opening downloads nothing. `openDemand` selects packages and files from the catalog and returns. Bytes move only when `resource` asks for a path.

## Catalog shape

`catalog` is a JSON string with this shape:

```json
{
  "format": 1,
  "id": "game-id",
  "version": 1,
  "requires": ["webgl"],
  "packages": [
    {
      "id": "core",
      "kind": "data",
      "quality": "default",
      "access": "public",
      "depends": [],
      "files": [
        {
          "path": "data/map.bin",
          "bytes": 4096,
          "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          "chunks": [
            {
              "bytes": 4096,
              "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            }
          ]
        }
      ]
    }
  ]
}
```

- `format` is `1`. `version` is `1`.
- `id` is the catalog identifier. It must match the `id` passed to `openDemand`.
- `requires` lists catalog-level feature or package ids that this catalog needs.
- Each package has `id`, `kind`, `quality`, `access: "public"`, `depends`, and `files`.
- `depends` lists other package ids that must also be selected.
- Each file has a relative `path`, uncompressed `bytes`, hex `sha256` of the whole file, and optional `chunks`.
- Each chunk has uncompressed `bytes` and hex `sha256`. When `chunks` is present, the file is the concatenation of those chunks in order.

## Validation

`openDemand` accepts only a catalog that satisfies every rule below. It rejects the open and leaves the network unused.

- Paths are safe relative data paths. Absolute paths, empty segments, `.` and `..`, backslashes, queries, fragments, and encoded traversal fail.
- Executable resources fail. The loader serves data files from the public catalog.
- Every requested package id must exist. Every `depends` id must exist and be selected, directly or through the requested set. Missing dependencies fail.
- Every name in `requires` must be satisfied by `features` or by a selected package id. Missing dependencies or features fail.
- `bytes` values are non-negative safe integers. `sha256` values are 64 lowercase hex characters. Chunk lengths must sum to the file `bytes` when chunks are present. Malformed sizes or hashes fail.
- Package ids, file paths, and chunk identities that collide as duplicates fail.
- `access` must be `"public"`. Private packages fail.

Requested packages, their dependencies, and the files those packages name form the selectable set. File selection stays lazy: the loader resolves chunks for a path when `resource` is called.

## Reading a file

`demand.resource(path)` serves one catalog file. The default call is a full `GET` and returns status `200` with the verified uncompressed body.

A range call passes an inclusive `Range` header:

```js
await demand.resource('data/map.bin', {
  headers: {Range: 'bytes=0-1023'},
  signal
})
```

The range must be the exact form `bytes=start-end`, with both ends inclusive and inside the file. A valid range returns status `206` and a `Content-Range` of `bytes start-end/total`. Other range forms are rejected.

`signal` aborts that `resource` call. Aborting one caller leaves other in-flight readers of the same chunk intact. Shared fetches stay isolated from a single abort.

Unknown paths, paths outside the selected packages, and integrity failures reject or fail the `Response` according to the load outcome. The loader returns verified bytes only.

## Block fetch and verification

For each needed chunk the loader issues `GET` to `base + 'blocks/' + sha256 + '.gz'`.

- The request uses no credentials.
- The request refuses redirects.
- The body is streamed as gzip with a hard limit of the declared uncompressed `bytes`. Extra inflate output fails the chunk.
- After inflate, the loader checks SHA-256 of the uncompressed bytes and the exact declared length.
- A full-file read verifies the whole-file `sha256` and the file `bytes` after chunks are assembled.

The loader fetches only the chunks required for the requested path or byte range. Unrelated catalog files stay on the origin until a later `resource` call.

Concurrent readers of the same chunk hash share one in-flight fetch. The loader bounds concurrent block fetches and retained uncompressed memory so a large catalog cannot unbounded-buffer the page.

## Cache and offline

`cache` is optional. Pass a `CacheStorage` `Cache`, or an adapter with `get(request)` and `put(request, response)` for verified raw chunks, keyed by chunk hash.

On read the loader revalidates a cached chunk: length and SHA-256 must still match the catalog before the bytes are served. A cache miss or a failed revalidation fetches the block again when the network is available.

Warm offline play serves chunks that already passed verification and still revalidate from cache. Cold offline play fails when a needed chunk is absent from cache and the network cannot supply it. The loader waits on the current `resource` call, cache read, and fetch. It does not poll for connectivity or catalog changes.

## Consumer checklist

1. Pin the Ed25519 raw public key from the trusted build.
2. Pass the catalog string and signature exactly as published.
3. Pass the package ids and host features for this session.
4. Await `openDemand`, then call `resource` for each needed path.
5. Use full `GET` or an inclusive `bytes=start-end` range.
6. Optionally supply `cache` and `fetch` for the host environment.
