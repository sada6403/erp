import * as ImageManipulator from 'expo-image-manipulator';
import { compressToLimit, MAX_UPLOAD_BYTES } from '../src/lib/pickImage';

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-image-picker', () => ({}));

const manip = ImageManipulator.manipulateAsync as jest.Mock;
const sizes: Record<string, number> = {};
beforeEach(() => {
  manip.mockReset();
  for (const k of Object.keys(sizes)) delete sizes[k];
  (global as unknown as { fetch: unknown }).fetch = jest.fn(async (uri: string) => ({ blob: async () => ({ size: sizes[uri] ?? 0 }) }));
});

const photo = { uri: 'file:///big.jpg', name: 'nic-front.jpg', type: 'image/jpeg' };

describe('compressToLimit: NIC photos are at most 1 MB', () => {
  it('keeps a small JPEG as it is', async () => {
    sizes[photo.uri] = 400_000;
    expect(await compressToLimit(photo)).toBe(photo);
    expect(manip).not.toHaveBeenCalled();
  });
  it('shrinks step by step until it fits', async () => {
    sizes[photo.uri] = 5_000_000;
    let n = 0;
    manip.mockImplementation(async () => {
      n += 1;
      const uri = `file:///out${n}.jpg`;
      sizes[uri] = n < 3 ? 2_000_000 : 900_000;
      return { uri };
    });
    const out = await compressToLimit(photo);
    expect(manip).toHaveBeenCalledTimes(3);
    expect(out).toEqual({ uri: 'file:///out3.jpg', name: 'nic-front.jpg', type: 'image/jpeg' });
    expect(sizes[out!.uri]).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
  });
  it('re-encodes a big PNG as JPEG and renames it', async () => {
    const png = { uri: 'file:///p.png', name: 'nic-back.png', type: 'image/png' };
    sizes[png.uri] = 300_000;
    manip.mockImplementation(async () => { sizes['file:///o.jpg'] = 200_000; return { uri: 'file:///o.jpg' }; });
    expect(await compressToLimit(png)).toEqual({ uri: 'file:///o.jpg', name: 'nic-back.jpg', type: 'image/jpeg' });
  });
  it('gives up (null) when even the smallest step is too big', async () => {
    sizes[photo.uri] = 9_000_000;
    manip.mockImplementation(async () => { sizes['file:///x.jpg'] = 3_000_000; return { uri: 'file:///x.jpg' }; });
    expect(await compressToLimit(photo)).toBeNull();
    expect(manip).toHaveBeenCalledTimes(6);
  });
});
