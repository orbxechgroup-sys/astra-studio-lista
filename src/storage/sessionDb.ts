import type { AppSettings, StudioFolder, StudioProject } from '../types/studio';

const DB_NAME = 'sonex-studio-db';
const LEGACY_SYNQ_DB = 'synq-studio-db';
const LEGACY_ASTRA_DB = 'astra-studio-lista-db';
const DB_VERSION = 2;
const STORE_PROJECTS = 'projects';
const STORE_FOLDERS = 'folders';
const STORE_SETTINGS = 'settings';
const STORE_AUDIO = 'audioBuffers';
const SETTINGS_KEY = 'app-settings';

export interface StoredAudioRecord {
  id: string;
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  channels: Float32Array[];
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;
let migrationPromise: Promise<void> | null = null;

function openNamedDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        db.createObjectStore(STORE_FOLDERS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS);
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function copyLegacyDbIfPopulated(targetDb: IDBDatabase, sourceName: string): Promise<boolean> {
  try {
    const legacyDb = await openNamedDb(sourceName);
    const [projects, folders, audio, settings] = await Promise.all([
      new Promise<StudioProject[]>((res) => {
        const r = legacyDb.transaction(STORE_PROJECTS, 'readonly').objectStore(STORE_PROJECTS).getAll();
        r.onsuccess = () => res((r.result as StudioProject[]) ?? []);
        r.onerror = () => res([]);
      }),
      new Promise<StudioFolder[]>((res) => {
        const r = legacyDb.transaction(STORE_FOLDERS, 'readonly').objectStore(STORE_FOLDERS).getAll();
        r.onsuccess = () => res((r.result as StudioFolder[]) ?? []);
        r.onerror = () => res([]);
      }),
      new Promise<StoredAudioRecord[]>((res) => {
        const r = legacyDb.transaction(STORE_AUDIO, 'readonly').objectStore(STORE_AUDIO).getAll();
        r.onsuccess = () => res((r.result as StoredAudioRecord[]) ?? []);
        r.onerror = () => res([]);
      }),
      new Promise<AppSettings | null>((res) => {
        const r = legacyDb.transaction(STORE_SETTINGS, 'readonly').objectStore(STORE_SETTINGS).get(SETTINGS_KEY);
        r.onsuccess = () => res((r.result as AppSettings) ?? null);
        r.onerror = () => res(null);
      }),
    ]);
    legacyDb.close();

    if (projects.length === 0 && folders.length === 0 && audio.length === 0 && !settings) {
      return false;
    }

    await new Promise<void>((resolve, reject) => {
      const tx = targetDb.transaction(
        [STORE_PROJECTS, STORE_FOLDERS, STORE_SETTINGS, STORE_AUDIO],
        'readwrite'
      );
      for (const p of projects) tx.objectStore(STORE_PROJECTS).put(p);
      for (const f of folders) tx.objectStore(STORE_FOLDERS).put(f);
      for (const a of audio) tx.objectStore(STORE_AUDIO).put(a);
      if (settings) tx.objectStore(STORE_SETTINGS).put(settings, SETTINGS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * One-time migration from legacy SynQ or Astra Studio Lista IndexedDB databases
 * into `sonex-studio-db` if `sonex-studio-db` is empty.
 */
async function ensureMigrated(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  if (!migrationPromise) {
    migrationPromise = (async () => {
      try {
        if (!indexedDB.databases) return;
        const dbs = await indexedDB.databases();
        const names = new Set(dbs.map((d) => d.name));
        const hasSynq = names.has(LEGACY_SYNQ_DB);
        const hasAstra = names.has(LEGACY_ASTRA_DB);
        if (!hasSynq && !hasAstra) return;

        const targetDb = await openNamedDb(DB_NAME);
        const existingCount = await new Promise<number>((res) => {
          const req = targetDb.transaction(STORE_PROJECTS, 'readonly').objectStore(STORE_PROJECTS).count();
          req.onsuccess = () => res(req.result || 0);
          req.onerror = () => res(0);
        });
        if (existingCount > 0) {
          targetDb.close();
          return;
        }

        const migratedSynq = hasSynq ? await copyLegacyDbIfPopulated(targetDb, LEGACY_SYNQ_DB) : false;
        if (!migratedSynq && hasAstra) {
          await copyLegacyDbIfPopulated(targetDb, LEGACY_ASTRA_DB);
        }
        targetDb.close();
      } catch (err) {
        console.warn('Sonex: legacy database migration skipped', err);
      }
    })();
  }
  await migrationPromise;
}

/**
 * Persistent cached IndexedDB connection eliminates repeated open/close overhead
 * that caused UI stalls during auto-save and recording stops.
 */
async function getDb(): Promise<IDBDatabase> {
  if (!cachedDbPromise) {
    cachedDbPromise = (async () => {
      await ensureMigrated();
      const db = await openNamedDb(DB_NAME);
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      db.onclose = () => {
        cachedDbPromise = null;
      };
      return db;
    })();
  }
  try {
    return await cachedDbPromise;
  } catch (err) {
    cachedDbPromise = null;
    throw err;
  }
}

// -------- Projects CRUD --------
export async function listProjectsFromDb(): Promise<StudioProject[]> {
  try {
    const db = await getDb();
    const list = await new Promise<StudioProject[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readonly');
      const req = tx.objectStore(STORE_PROJECTS).getAll();
      req.onsuccess = () => resolve((req.result as StudioProject[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    console.warn('Sonex: failed to list projects', err);
    return [];
  }
}

export async function saveProjectToDb(project: StudioProject): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      tx.objectStore(STORE_PROJECTS).put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to save project', err);
  }
}

export async function deleteProjectFromDb(projectId: string): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      tx.objectStore(STORE_PROJECTS).delete(projectId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to delete project', err);
  }
}

// -------- Folders CRUD --------
export async function listFoldersFromDb(): Promise<StudioFolder[]> {
  try {
    const db = await getDb();
    const list = await new Promise<StudioFolder[]>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readonly');
      const req = tx.objectStore(STORE_FOLDERS).getAll();
      req.onsuccess = () => resolve((req.result as StudioFolder[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    console.warn('Sonex: failed to list folders', err);
    return [];
  }
}

export async function saveFolderToDb(folder: StudioFolder): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readwrite');
      tx.objectStore(STORE_FOLDERS).put(folder);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to save folder', err);
  }
}

export async function deleteFolderFromDb(folderId: string): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readwrite');
      tx.objectStore(STORE_FOLDERS).delete(folderId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to delete folder', err);
  }
}

// -------- App Settings CRUD --------
export async function loadSettingsFromDb(): Promise<AppSettings | null> {
  try {
    const db = await getDb();
    return await new Promise<AppSettings | null>((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, 'readonly');
      const req = tx.objectStore(STORE_SETTINGS).get(SETTINGS_KEY);
      req.onsuccess = () => resolve((req.result as AppSettings) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to load settings', err);
    return null;
  }
}

export async function saveSettingsToDb(settings: AppSettings): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, 'readwrite');
      tx.objectStore(STORE_SETTINGS).put(settings, SETTINGS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to save settings', err);
  }
}

// -------- Audio Buffers CRUD --------
export async function saveAudioBufferToDb(id: string, buffer: AudioBuffer): Promise<void> {
  try {
    const channels: Float32Array[] = [];
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      channels.push(new Float32Array(buffer.getChannelData(ch)));
    }
    const record: StoredAudioRecord = {
      id,
      sampleRate: buffer.sampleRate,
      numberOfChannels: buffer.numberOfChannels,
      length: buffer.length,
      channels,
    };
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readwrite');
      tx.objectStore(STORE_AUDIO).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to save audio buffer', err);
  }
}

export async function loadAudioBufferFromDb(
  id: string,
  ctx: BaseAudioContext
): Promise<AudioBuffer | null> {
  try {
    const db = await getDb();
    const record = await new Promise<StoredAudioRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const req = tx.objectStore(STORE_AUDIO).get(id);
      req.onsuccess = () => resolve((req.result as StoredAudioRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
    if (!record || record.channels.length === 0) return null;

    const buffer = ctx.createBuffer(
      record.numberOfChannels,
      record.length,
      record.sampleRate
    );
    for (let ch = 0; ch < record.numberOfChannels; ch++) {
      buffer.copyToChannel(new Float32Array(record.channels[ch]), ch);
    }
    return buffer;
  } catch (err) {
    console.warn('Sonex: failed to load audio buffer', err);
    return null;
  }
}

export async function deleteAudioBufferFromDb(id: string): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readwrite');
      tx.objectStore(STORE_AUDIO).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to delete audio buffer', err);
  }
}

export async function duplicateAudioBufferInDb(
  sourceId: string,
  newId: string
): Promise<boolean> {
  try {
    const db = await getDb();
    const record = await new Promise<StoredAudioRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const req = tx.objectStore(STORE_AUDIO).get(sourceId);
      req.onsuccess = () => resolve((req.result as StoredAudioRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
    if (!record) return false;

    const copy: StoredAudioRecord = {
      ...record,
      id: newId,
      channels: record.channels.map((ch) => new Float32Array(ch)),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readwrite');
      tx.objectStore(STORE_AUDIO).put(copy);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (err) {
    console.warn('Sonex: failed to duplicate audio buffer', err);
    return false;
  }
}

export async function pruneOrphanedAudioBuffers(): Promise<{ removed: number; freedBytes: number }> {
  try {
    const db = await getDb();
    const [projects, audios] = await Promise.all([
      new Promise<StudioProject[]>((res, rej) => {
        const r = db.transaction(STORE_PROJECTS, 'readonly').objectStore(STORE_PROJECTS).getAll();
        r.onsuccess = () => res((r.result as StudioProject[]) ?? []);
        r.onerror = () => rej(r.error);
      }),
      new Promise<StoredAudioRecord[]>((res, rej) => {
        const r = db.transaction(STORE_AUDIO, 'readonly').objectStore(STORE_AUDIO).getAll();
        r.onsuccess = () => res((r.result as StoredAudioRecord[]) ?? []);
        r.onerror = () => rej(r.error);
      }),
    ]);

    const referencedIds = new Set<string>();
    for (const p of projects) {
      for (const t of p.tracks) {
        for (const c of t.clips) referencedIds.add(c.bufferId);
      }
    }

    const toDelete = audios.filter((a) => !referencedIds.has(a.id));
    let freedBytes = 0;
    if (toDelete.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_AUDIO, 'readwrite');
        const store = tx.objectStore(STORE_AUDIO);
        for (const a of toDelete) {
          freedBytes += a.length * a.numberOfChannels * 4;
          store.delete(a.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    return { removed: toDelete.length, freedBytes };
  } catch (err) {
    console.warn('Sonex: failed to prune orphaned buffers', err);
    return { removed: 0, freedBytes: 0 };
  }
}

export async function getStorageStats(): Promise<{
  projectCount: number;
  folderCount: number;
  audioCount: number;
  estimatedBytes: number;
}> {
  try {
    const db = await getDb();
    const [projects, folders, audios] = await Promise.all([
      new Promise<StudioProject[]>((res, rej) => {
        const r = db.transaction(STORE_PROJECTS, 'readonly').objectStore(STORE_PROJECTS).getAll();
        r.onsuccess = () => res((r.result as StudioProject[]) ?? []);
        r.onerror = () => rej(r.error);
      }),
      new Promise<StudioFolder[]>((res, rej) => {
        const r = db.transaction(STORE_FOLDERS, 'readonly').objectStore(STORE_FOLDERS).getAll();
        r.onsuccess = () => res((r.result as StudioFolder[]) ?? []);
        r.onerror = () => rej(r.error);
      }),
      new Promise<StoredAudioRecord[]>((res, rej) => {
        const r = db.transaction(STORE_AUDIO, 'readonly').objectStore(STORE_AUDIO).getAll();
        r.onsuccess = () => res((r.result as StoredAudioRecord[]) ?? []);
        r.onerror = () => rej(r.error);
      }),
    ]);

    let estimatedBytes = 0;
    for (const a of audios) {
      estimatedBytes += a.length * a.numberOfChannels * 4;
    }
    estimatedBytes += JSON.stringify(projects).length + JSON.stringify(folders).length;
    return {
      projectCount: projects.length,
      folderCount: folders.length,
      audioCount: audios.length,
      estimatedBytes,
    };
  } catch {
    return { projectCount: 0, folderCount: 0, audioCount: 0, estimatedBytes: 0 };
  }
}

export async function clearAllStudioData(): Promise<void> {
  try {
    const db = await getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        [STORE_PROJECTS, STORE_FOLDERS, STORE_SETTINGS, STORE_AUDIO],
        'readwrite'
      );
      tx.objectStore(STORE_PROJECTS).clear();
      tx.objectStore(STORE_FOLDERS).clear();
      tx.objectStore(STORE_SETTINGS).clear();
      tx.objectStore(STORE_AUDIO).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Sonex: failed to clear all data', err);
  }
}
