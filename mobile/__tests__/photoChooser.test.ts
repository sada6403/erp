// The Camera / Gallery chooser must have a title and a message, and the login field must name the mobile number, in every language.
import { Alert } from 'react-native';
import en from '../src/i18n/en.json';
import ta from '../src/i18n/ta.json';
import si from '../src/i18n/si.json';
import { pickImage } from '../src/lib/pickImage';

jest.mock('expo-image-picker', () => ({ requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));

const languages = [
  ['en', en, 'Mobile'],
  ['ta', ta, 'கைப்பேசி'],
  ['si', si, 'ජංගම'],
] as const;

describe.each(languages)('%s', (_lang, tree, mobileWord) => {
  it('opens the chooser with a title and a message', async () => {
    // Press the third button (Cancel) as soon as the chooser opens.
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => buttons?.[2]?.onPress?.());
    const t = ((key: string) => key.split('.').reduce((o: any, k) => o?.[k], tree) ?? '') as any;
    await expect(pickImage(t, 'slip')).resolves.toBeNull();
    const [title, message, buttons] = alert.mock.calls[0]!;
    expect(title).toBeTruthy();
    expect(message).toBeTruthy();
    expect(title).toBe(tree.photo.title);
    expect(message).toBe(tree.photo.message);
    expect(buttons?.map((b) => b.text)).toEqual([tree.slip.camera, tree.slip.gallery, tree.common.cancel]);
    alert.mockRestore();
  });

  it('keeps the mobile number in both the login label and its placeholder', () => {
    expect(tree.auth.identifier).toContain(mobileWord);
    expect(tree.auth.identifierPlaceholder).toContain(mobileWord);
  });
});
