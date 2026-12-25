/** Cloud saves travel as gzip + base64, about half the size of the exported JSON. */

/** Must match the check constraint on city_saves.data. */
export const MAX_CLOUD_BYTES = 4 * 1024 * 1024;

async function pipe(bytes: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(through as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream as unknown as BodyInit).arrayBuffer());
}

export async function packSave(json: string): Promise<string> {
  const bytes = await pipe(new TextEncoder().encode(json), new CompressionStream('gzip'));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function unpackSave(packed: string): Promise<string> {
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await pipe(bytes, new DecompressionStream('gzip')));
}
