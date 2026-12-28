// Check the file contents before rendering a preview or sending any bytes to OPS.
const formats = {
  jpeg: { ext: /\.jpe?g$/iu, start: [255, 216, 255] },
  png: { ext: /\.png$/iu, start: [137, 80, 78, 71, 13, 10, 26, 10] },
  webp: { ext: /\.webp$/iu, start: [82, 73, 70, 70] },
};
export async function validateImage(file: File) {
  if (
    !file.size ||
    file.size > 4194304 ||
    file.name.length > 180 ||
    /[\\/\u0000-\u001f]/u.test(file.name)
  )
    return false;
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const match = Object.entries(formats).find(
    ([kind, { ext, start }]) =>
      ext.test(file.name) &&
      (!file.type || file.type === 'image/' + kind) &&
      start.every((b, i) => bytes[i] === b),
  );
  if (!match) return false;
  if (match[0] === 'webp' && ![87, 69, 66, 80].every((b, i) => bytes[8 + i] === b)) return false;
  const bitmap = await createImageBitmap(file);
  try {
    return (
      bitmap.width > 0 &&
      bitmap.height > 0 &&
      bitmap.width <= 8192 &&
      bitmap.height <= 8192 &&
      bitmap.width * bitmap.height <= 20000000
    );
  } finally {
    bitmap.close();
  }
}
export function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result.slice(reader.result.indexOf(',') + 1))
        : reject(new Error('INVALID_IMAGE'));
    reader.onerror = () => reject(new Error('INVALID_IMAGE'));
    reader.readAsDataURL(file);
  });
}
