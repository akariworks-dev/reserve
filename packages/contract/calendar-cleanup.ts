// The server returned a final status before the response stream failed.
export function brokenBody(status: number) {
  return new Response(new ReadableStream({
    cancel() { throw Error('stream cleanup failed') },
  }), { status, headers: { 'Retry-After': '0' } })
}
