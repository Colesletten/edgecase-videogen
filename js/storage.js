// On-device file storage for exports (Origin Private File System).

export async function opfsSupported() {
  // The real test happens when the worker opens the file; callers fall back to memory if that fails.
  try {
    if (!navigator.storage || !navigator.storage.getDirectory || !window.Worker) return false;
    await navigator.storage.getDirectory();
    return true;
  } catch {
    return false;
  }
}

// One worker per file. Gives a WritableStream that Mediabunny's StreamTarget can use.
export class OpfsFile {
  constructor(name) {
    this.name = name;
    this.worker = new Worker(new URL('./opfs-worker.js', import.meta.url));
    this.nextId = 1;
    this.waiting = new Map();
    this.worker.onmessage = (e) => {
      const { id, ok, error } = e.data;
      const w = this.waiting.get(id);
      this.waiting.delete(id);
      if (w) (ok ? w.resolve() : w.reject(new Error(error)));
    };
  }
  call(msg, transfer) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer || []);
    });
  }
  async open() { await this.call({ op: 'open', name: this.name }); }
  writable() {
    return new WritableStream({
      write: (chunk) => {
        const copy = chunk.data.slice(); // our own copy, safe to hand to the worker
        return this.call({ op: 'write', data: copy, position: chunk.position }, [copy.buffer]);
      },
    });
  }
  async close() {
    await this.call({ op: 'close' });
    this.worker.terminate();
  }
  async getFile(type = 'video/mp4') {
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle(this.name);
    const f = await fh.getFile();
    // Re-wrap so the file carries the right type for sharing.
    return new File([f], this.name, { type });
  }
}

export async function clearExports() {
  try {
    const root = await navigator.storage.getDirectory();
    for await (const [name] of root.entries()) {
      if (name.startsWith('edge-case-')) await root.removeEntry(name);
    }
  } catch { /* nothing to clear */ }
}
