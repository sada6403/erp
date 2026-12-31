import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import type { TFunction } from 'i18next';

export interface PickedImage {
  uri: string;
  name: string;
  type: string;
}

// a camera original can be large; it is shrunk below, so only refuse something absurd
const MAX_BYTES = 40 * 1024 * 1024;
/** Every picked photo (NIC front/back, slips) is shrunk to at most this size before it is uploaded. */
export const MAX_UPLOAD_BYTES = 1024 * 1024;
/** Longest-side / quality steps tried in order until the file fits; a NIC stays readable down to the last step. */
const SHRINK_STEPS: { width: number; quality: number }[] = [
  { width: 1600, quality: 0.8 }, { width: 1400, quality: 0.7 }, { width: 1200, quality: 0.6 },
  { width: 1000, quality: 0.5 }, { width: 800, quality: 0.45 }, { width: 640, quality: 0.4 },
];

async function sizeOf(uri: string): Promise<number> {
  const blob = await (await fetch(uri)).blob();
  return blob.size;
}

/**
 * Re-encodes a photo as JPEG and shrinks it step by step until it is at most 1 MB. Returns the new file, or the
 * original when it is already small enough. Resolves null only when even the smallest step is too big.
 */
export async function compressToLimit(img: PickedImage, limit: number = MAX_UPLOAD_BYTES): Promise<PickedImage | null> {
  try {
    if ((await sizeOf(img.uri)) <= limit && img.type === 'image/jpeg') return img;
  } catch {
    /* size unknown: just compress */
  }
  for (const step of SHRINK_STEPS) {
    try {
      const out = await ImageManipulator.manipulateAsync(img.uri, [{ resize: { width: step.width } }], { compress: step.quality, format: ImageManipulator.SaveFormat.JPEG });
      if ((await sizeOf(out.uri)) <= limit) return { uri: out.uri, name: img.name.replace(/\.[a-z]+$/i, '') + '.jpg', type: 'image/jpeg' };
    } catch {
      return null;
    }
  }
  return null;
}

function toPicked(a: ImagePicker.ImagePickerAsset, fallback: string): PickedImage | null {
  if (a.fileSize && a.fileSize > MAX_BYTES) return null;
  const type = a.mimeType && /^image\/(jpeg|png|webp)$/.test(a.mimeType) ? a.mimeType : 'image/jpeg';
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  return { uri: a.uri, name: `${fallback}.${ext}`, type };
}

/** Camera or gallery, chosen by the user. Resolves null when cancelled, denied or too large. Never throws. */
export async function pickImage(t: TFunction, fallbackName: string, onDenied?: () => void): Promise<PickedImage | null> {
  const source = await new Promise<'camera' | 'gallery' | null>((resolve) => {
    Alert.alert(
      t('photo.title'),
      t('photo.message'),
      [
        { text: t('slip.camera'), onPress: () => resolve('camera') },
        { text: t('slip.gallery'), onPress: () => resolve('gallery') },
        { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
  if (!source) return null;
  try {
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        onDenied?.();
        return null;
      }
    }
    const res =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
    if (res.canceled || !res.assets?.[0]) return null;
    const picked = toPicked(res.assets[0], fallbackName);
    return picked ? await compressToLimit(picked) : null;
  } catch {
    onDenied?.();
    return null;
  }
}

/** React Native FormData file part. */
export function filePart(img: PickedImage): Blob {
  return { uri: img.uri, name: img.name, type: img.type } as unknown as Blob;
}
