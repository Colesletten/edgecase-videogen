// Writes export files straight to the browser's private on-device storage, so a
// 5-minute 1080p video never has to sit in memory. Runs as a worker because
// Safari only allows fast file writes there.
let access = null;

self.onmessage = async (e) => {
  const { id, op, name, data, position } = e.data;
  try {
    if (op === 'open') {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(name, { create: true });
      access = await fh.createSyncAccessHandle();
      await access.truncate(0);
    } else if (op === 'write') {
      await access.write(data, { at: position });
    } else if (op === 'close') {
      await access.flush();
      await access.close();
      access = null;
    }
    self.postMessage({ id, ok: true });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
