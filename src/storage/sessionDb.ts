import type { AppSettings, StudioFolder, StudioProject } from '../types/studio';

const DB_NAME = 'astra-studio-lista-db';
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

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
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

// -------- Projects CRUD --------
export async function listProjectsFromDb(): Promise<StudioProject[]> {
  try {
    const db = await openDb();
    const list = await new Promise<StudioProject[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readonly');
      const req = tx.objectStore(STORE_PROJECTS).getAll();
      req.onsuccess = () => resolve((req.result as StudioProject[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    console.warn('Astra Studio: failed to list projects', err);
    return [];
  }
}

export async function saveProjectToDb(project: StudioProject): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      tx.objectStore(STORE_PROJECTS).put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to save project', err);
  }
}

export async function deleteProjectFromDb(projectId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      tx.objectStore(STORE_PROJECTS).delete(projectId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to delete project', err);
  }
}

// -------- Folders CRUD --------
export async function listFoldersFromDb(): Promise<StudioFolder[]> {
  try {
    const db = await openDb();
    const list = await new Promise<StudioFolder[]>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readonly');
      const req = tx.objectStore(STORE_FOLDERS).getAll();
      req.onsuccess = () => resolve((req.result as StudioFolder[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    console.warn('Astra Studio: failed to list folders', err);
    return [];
  }
}

export async function saveFolderToDb(folder: StudioFolder): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readwrite');
      tx.objectStore(STORE_FOLDERS).put(folder);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to save folder', err);
  }
}

export async function deleteFolderFromDb(folderId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readwrite');
      tx.objectStore(STORE_FOLDERS).delete(folderId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to delete folder', err);
  }
}

// -------- App Settings CRUD --------
export async function loadSettingsFromDb(): Promise<AppSettings | null> {
  try {
    const db = await openDb();
    const settings = await new Promise<AppSettings | null>((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, 'readonly');
      const req = tx.objectStore(STORE_SETTINGS).get(SETTINGS_KEY);
      req.onsuccess = () => resolve((req.result as AppSettings) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return settings;
  } catch (err) {
    console.warn('Astra Studio: failed to load settings', err);
    return null;
  }
}

export async function saveSettingsToDb(settings: AppSettings): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, 'readwrite');
      tx.objectStore(STORE_SETTINGS).put(settings, SETTINGS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to save settings', err);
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
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readwrite');
      tx.objectStore(STORE_AUDIO).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to save audio buffer', err);
  }
}

export async function loadAudioBufferFromDb(
  id: string,
  ctx: BaseAudioContext
): Promise<AudioBuffer | null> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredAudioRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const req = tx.objectStore(STORE_AUDIO).get(id);
      req.onsuccess = () => resolve((req.result as StoredAudioRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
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
    console.warn('Astra Studio: failed to load audio buffer', err);
    return null;
  }
}

export async function deleteAudioBufferFromDb(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readwrite');
      tx.objectStore(STORE_AUDIO).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to delete audio buffer', err);
  }
}

export async function duplicateAudioBufferInDb(
  sourceId: string,
  newId: string
): Promise<boolean> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredAudioRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const req = tx.objectStore(STORE_AUDIO).get(sourceId);
      req.onsuccess = () => resolve((req.result as StoredAudioRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
    if (!record) {
      db.close();
      return false;
    }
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
    db.close();
    return true;
  } catch (err) {
    console.warn('Astra Studio: failed to duplicate audio buffer', err);
    return false;
  }
}

export async function getStorageStats(): Promise<{
  projectCount: number;
  folderCount: number;
  audioCount: number;
  estimatedBytes: number;
}> {
  try {
    const db = await openDb();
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
    db.close();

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
    const db = await openDb();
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
    db.close();
  } catch (err) {
    console.warn('Astra Studio: failed to clear all data', err);
  }
}
