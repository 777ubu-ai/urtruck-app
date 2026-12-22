// Временный URL существует только в браузере до начала загрузки.
export async function saveFile(data, kind) {
  const mime =
    kind === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const bytes = Uint8Array.from(atob(data), (s) => s.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = 'UrTruck-' + Date.now() + '.' + kind;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
export async function shareText(text) {
  if (!navigator.share) throw Error('share_unavailable');
  await navigator.share({ text });
}
