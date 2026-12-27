import { createHash, randomUUID } from 'crypto'

const extensions: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' }
export function uploadObjectName(companyId: string, contentType: string, objectId: string = randomUUID()) {
  if (!companyId || !extensions[contentType]) throw new Error('Invalid upload owner or type')
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(objectId)) throw new Error('Invalid upload object identity')
  return createHash('sha256').update(companyId).digest('hex').slice(0, 24) + '-' + objectId + extensions[contentType]
}

/** Reject before allocating an unbounded request buffer, including chunked bodies. */
export async function readImageBody(request: Request, maxBytes: number, contentType: string) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid upload limit')
  const length = request.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new Error('Invalid image size')
  if (!request.body) throw new Error('Invalid image size')
  const reader = request.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > maxBytes) throw new Error('Invalid image size')
      chunks.push(next.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
  if (!size) throw new Error('Invalid image size')
  const buffer = Buffer.concat(chunks, size)
  const hex = buffer.subarray(0, 8).toString('hex')
  const valid = contentType === 'image/png' ? hex === '89504e470d0a1a0a'
    : contentType === 'image/jpeg' ? hex.startsWith('ffd8ff')
    : contentType === 'image/gif' ? /^GIF8[79]a/.test(buffer.subarray(0, 6).toString('ascii'))
    : contentType === 'image/webp' && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  if (!valid) throw new Error('Image contents do not match the declared type')
  return buffer
}
