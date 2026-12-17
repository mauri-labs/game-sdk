export function gameEventStream(
  url: string | URL,
  receive: (message: object | string) => void,
  options: {
    decode: (bytes: Uint8Array) => object | string
    unavailable?: () => void
    fetchImpl?: typeof fetch
    schedule?: typeof setTimeout
    cancel?: typeof clearTimeout
    random?: () => number
  },
): {start(): void; stop(): void}
