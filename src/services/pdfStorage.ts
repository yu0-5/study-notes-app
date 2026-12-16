// 原件单独保存，避免把二进制编码进 localStorage 或发送给模型。
const store = 'originals';

function transaction<T>(mode: IDBTransactionMode, run: (files: IDBObjectStore) => () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('study-pdf-v1', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(store);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(store, mode);
        const result = run(tx.objectStore(store));
        tx.oncomplete = () => resolve(result());
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export function readPdf(id: string): Promise<Blob | undefined> {
  return transaction('readonly', files => {
    const request = files.get(id);
    return () => request.result as Blob | undefined;
  });
}

export function updatePdfs(added: Map<string, Blob>, removed: string[]) {
  return transaction('readwrite', files => {
    added.forEach((file, id) => files.put(file, id));
    removed.forEach(id => files.delete(id));
    return () => undefined;
  });
}
