/**
 * Offline persistence for Runrail on a phone (IndexedDB `runrail-phone-v1`).
 *
 * Security invariants:
 * - Caches thread summaries, thread snapshots, drafts, and queued `send` messages only.
 * - Never queues approvals, questions, stop, or archive actions offline.
 * - Wipes the entire database immediately when the phone is unpaired (`PHONE_NOT_PAIRED`).
 */

const DB_NAME = "runrail-phone-v1"
const DB_VERSION = 1
const STORE_KV = "kv"
const STORE_OUTBOX = "outbox"

export interface OutboxMessage {
  readonly clientMessageId: string
  readonly threadId: string
  readonly text: string
  readonly createdAt: number
}

export interface CachedSnapshot<T> {
  readonly data: T
  readonly savedAt: number
}

function openDb(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV)
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) db.createObjectStore(STORE_OUTBOX, { keyPath: "clientMessageId" })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

export async function readCached<T>(key: string): Promise<CachedSnapshot<T> | undefined> {
  const db = await openDb()
  if (db === undefined) return undefined
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_KV, "readonly")
      const req = tx.objectStore(STORE_KV).get(key)
      req.onsuccess = () => {
        const value = req.result as CachedSnapshot<T> | undefined
        resolve(value !== undefined && typeof value.savedAt === "number" ? value : undefined)
      }
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    } finally {
      db.close()
    }
  })
}

export async function writeCached<T>(key: string, data: T): Promise<void> {
  const db = await openDb()
  if (db === undefined) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_KV, "readwrite")
      const entry: CachedSnapshot<T> = { data, savedAt: Date.now() }
      tx.objectStore(STORE_KV).put(entry, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    } finally {
      db.close()
    }
  })
}

export async function enqueueOutbox(message: OutboxMessage): Promise<void> {
  const db = await openDb()
  if (db === undefined) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readwrite")
      tx.objectStore(STORE_OUTBOX).put(message)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    } finally {
      db.close()
    }
  })
}

export async function listOutbox(threadId?: string): Promise<readonly OutboxMessage[]> {
  const db = await openDb()
  if (db === undefined) return []
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readonly")
      const req = tx.objectStore(STORE_OUTBOX).getAll()
      req.onsuccess = () => {
        const all = ((req.result as OutboxMessage[] | undefined) ?? []).sort((a, b) => a.createdAt - b.createdAt)
        resolve(threadId === undefined ? all : all.filter((item) => item.threadId === threadId))
      }
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    } finally {
      db.close()
    }
  })
}

export async function removeOutbox(clientMessageId: string): Promise<void> {
  const db = await openDb()
  if (db === undefined) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readwrite")
      tx.objectStore(STORE_OUTBOX).delete(clientMessageId)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    } finally {
      db.close()
    }
  })
}

/** Wipes all cached threads, snapshots, and queued messages (called on unpair). */
export async function wipePhoneStorage(): Promise<void> {
  if (typeof indexedDB === "undefined") return
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}
