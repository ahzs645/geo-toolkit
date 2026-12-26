/**
 * The names of the LAS files that a `.lasd` file of ArcGIS lists, without their folders and each once. Its format is
 * not published; the paths are plain text in it, of one or of two bytes a letter.
 */
export function filesOfLasd(data: Uint8Array): string[] {
  const names = new Map<string, string>()
  const texts = [new TextDecoder('latin1').decode(data)]
  for (const start of [0, 1]) texts.push(new TextDecoder('utf-16le').decode(data.subarray(start)))
  for (const text of texts)
    // eslint-disable-next-line no-control-regex
    for (const [path] of text.matchAll(/[^\u0000-\u001f"<>|?*]{1,400}?\.(?:las|laz|zlas)(?![a-z0-9])/gi)) {
      const name = path.split(/[\\/]/).pop()!.trim()
      // Two bytes read as one letter, or the other way round, give letters no path begins with.
      if (/^[\p{L}\p{N}_.\- ()&+,'=#@!~[\]{}]+$/u.test(name))
        names.set(name.toLowerCase(), names.get(name.toLowerCase()) ?? name)
    }
  return [...names.values()]
}
