// The backend is stopping (core >= 0.1.343: coreApi.onShutdown / isShuttingDown, a restart after
// an update or a systemctl stop). From then on no process or worker is started: the sandbox, OCR
// and text extraction, the database tools, the AI server's control over SSH. Nothing needs saving
// (answers in progress are lost on a restart, as before; the chat offers "Answer it now").
let stopping = false;
let coreRef = null;

function init(coreApi) {
  coreRef = coreApi;
  if (typeof coreApi.onShutdown === 'function') coreApi.onShutdown(async () => { stopping = true; });
}

const isStopping = () => stopping || Boolean(coreRef && typeof coreRef.isShuttingDown === 'function' && coreRef.isShuttingDown());

// Throws before starting a process or worker while the backend is stopping.
function guard() {
  if (isStopping()) throw Object.assign(new Error('The AI is restarting. Try again in a moment.'), { code: 'shutting_down' });
}

module.exports = { init, isStopping, guard };
