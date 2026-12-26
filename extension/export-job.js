// A lost reply must never cause the caller to repeat a download. Keep the
// result briefly so a caller can ask about the original request by ID.
const jobs = new Map();

export function exportControl({ command, jobId }, respond) {
  if (command !== 'exportStatus' && command !== 'cancelExport') return false;
  const job = jobs.get(jobId);
  if (command === 'cancelExport') job?.controller.abort(new Error('Export canceled'));
  respond(job?.result ?? { pending: !!job });
  return true;
}

export function runExport(jobId, run, respond) {
  const controller = new AbortController();
  const job = { controller };
  jobs.set(jobId, job);
  const finish = result => {
    job.result = result;
    setTimeout(() => jobs.delete(jobId), 60_000);
    respond(result);
  };
  run(controller.signal).then(finish, error => finish({ error: error.message, code: error.code }));
}

export async function sendExport(message, signal) {
  signal?.throwIfAborted();
  const jobId = crypto.randomUUID();
  const control = command => chrome.runtime.sendMessage({ to: message.to, command, jobId });
  const cancel = () => control('cancelExport').catch(() => {});
  const missing = new Error('Lost contact with the export. Check Chrome Downloads before trying again.');
  let timer;
  let active = true;
  // Only probe status if the original reply is missing or slow.
  const result = Promise.withResolvers();
  const probe = async () => {
    try {
      const status = await exportStep(null, 'checking the export', () => control('exportStatus'), 10_000);
      if (!active) return;
      if (!status || status.pending === false) result.reject(missing);
      else if (status.pending) timer = setTimeout(probe, 2000);
      else result.resolve(status);
    } catch {
      result.reject(missing);
    }
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    timer = setTimeout(probe, 2000);
    chrome.runtime.sendMessage({ ...message, jobId }).then(answer => {
      if (answer) result.resolve(answer);
    }, error => {
      if (!/message (port|channel) closed|receiving end does not exist/i.test(error.message)) result.reject(error);
    });
    return await result.promise;
  } finally {
    active = false;
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// Limit individual stages, so a batch of many books can keep making progress.
export async function exportStep(signal, stage, run, timeout = 120_000, message = `Timed out while ${stage}.`) {
  signal?.throwIfAborted();
  let timer, stop;
  try {
    const interrupted = new Promise((_, reject) => {
      stop = () => reject(signal.reason);
      signal?.addEventListener('abort', stop, { once: true });
      timer = setTimeout(() => reject(new Error(message)), timeout);
    });
    return await Promise.race([run(), interrupted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
