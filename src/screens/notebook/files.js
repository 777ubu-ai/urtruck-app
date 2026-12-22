import { Platform, Share } from 'react-native';
import * as FS from 'expo-file-system/legacy';
export async function saveFile(data, kind) {
  const name = 'UrTruck-' + Date.now() + '.' + kind;
  const options = { encoding: FS.EncodingType.Base64 };
  if (Platform.OS === 'android') {
    const saf = FS.StorageAccessFramework;
    const permission = await saf.requestDirectoryPermissionsAsync();
    if (!permission.granted) return;
    const uri = await saf.createFileAsync(
      permission.directoryUri,
      name,
      kind === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    await FS.writeAsStringAsync(uri, data, options);
    return;
  }
  const uri = FS.cacheDirectory + name;
  try {
    await FS.writeAsStringAsync(uri, data, options);
    await Share.share({ url: uri });
  } finally {
    await FS.deleteAsync(uri, { idempotent: true });
  }
}
export const shareText = (message) => Share.share({ message });
