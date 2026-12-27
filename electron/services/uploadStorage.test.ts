import { expect, it } from 'vitest'
import { readImageBody, uploadObjectName } from '../../backend/lib/uploadStorage'

it('separates tenants even for the same object identity and never uses a requested basename', () => {
  expect(uploadObjectName('tenant-a','image/png','same')).not.toBe(uploadObjectName('tenant-b','image/png','same'))
  expect(uploadObjectName('tenant-a','image/png')).not.toBe(uploadObjectName('tenant-a','image/png'))
})
it('rejects oversized declared or chunked input and MIME spoofing', async () => {
  await expect(readImageBody({headers:{get:()=> '100'},body:null} as unknown as Request,10,'image/png')).rejects.toThrow('size')
  await expect(readImageBody(new Request('https://fixture.test',{method:'POST',body:'12345678901'}),10,'image/png')).rejects.toThrow('size')
  await expect(readImageBody(new Request('https://fixture.test',{method:'POST',body:'not an image'}),100,'image/png')).rejects.toThrow('contents')
})
it('accepts a correctly bounded PNG signature', async () => {
  const png=Buffer.from('89504e470d0a1a0a','hex')
  expect(await readImageBody(new Request('https://fixture.test',{method:'POST',body:png}),100,'image/png')).toEqual(png)
})
