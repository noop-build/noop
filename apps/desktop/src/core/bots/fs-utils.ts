import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Write a file atomically: write a sibling temp file, then rename over the target. */
export async function writeFileAtomic(filePath: string, content: string) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, filePath)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

export async function readFileIfExists(filePath: string) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

export function isNotFound(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/**
 * Runs operations one at a time, in call order. Only the app-server daemon
 * writes NOOP_HOME (one per NOOP_HOME), so serializing in process is enough.
 */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation)
    tail = result.catch(() => undefined)
    return result
  }
}
